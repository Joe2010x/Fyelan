# Deploying the game runtime to Azure

The Azure VM is a second host for the same runtime that runs on evroc (`docs/deploy-evroc.md`).
Nothing in the runtime changes: `docker/Dockerfile`, `docker/compose.yaml`, `docker/Caddyfile`, the
image tag, and the three environment contracts (`SESSION_VERIFY_URL`, `DATABASE_URL`,
`PUBLIC_ORIGIN`) are identical, because `docs/promptplay-platform.md` §3 says the runtime may only
depend on those contracts and never on a cloud provider SDK. That rule is what makes this document
so short — there is no Azure-specific code, only Azure-specific *infrastructure* around it.

> **Status (2026-12-31, live):** provisioned in `rg-fyelan` (swedencentral), VM `Standard_B2s_v2`
> (2 vCPU / 8 GB, the same class as the evroc `a1a.s`), public IP `172.160.254.192`, Docker
> installed, `docker compose up -d` done and all three containers healthy. The A record for
> `play.fyelan.com` points at this IP and Caddy holds a Let's Encrypt certificate for it;
> `https://play.fyelan.com/healthz` answers from `172.160.254.192`.
>
> The runtime database was migrated from the evroc VM (711 finished matches and the room `8ARKX`,
> restored by the runtime as `1 room(s) restored`), and the evroc VM is still up as the fallback
> until its credit runs out at the end of February.

## 0. Why this is a config change and not a rewrite

| Thing | Where it lives | Changed for Azure? |
| --- | --- | --- |
| runtime image | `ghcr.io/joe2010x/fyelan-game:<tag>` (public package) | no |
| container hardening (`read_only`, `cap_drop`, `pids_limit`, 256 MB) | `docker/compose.yaml` | no |
| TLS + the `/sandbox/*` route | `docker/Caddyfile` (only `play.fyelan.com`) | no |
| rooms and finished matches | the `fyelan-data` volume → `file:/data/fyelan.db` | a copied file, not code |
| who a socket is | `SESSION_VERIFY_URL=https://www.fyelan.com/api/session` | no |
| where the pages are | Cloudflare Worker `vars.PLAY_URL` in `wrangler.jsonc` | no |
| where the runtime is | the DNS A record for `play` | **yes — §4** |

## 1. Prerequisites

| Check | Command | Expected |
| --- | --- | --- |
| CLI + login | `az account show --query name -o tsv` | `Azure subscription 1` (if it answers `AADSTS50076`, run `az login --tenant <tenant>`, MFA needs a browser) |
| resource group | `az group show -n rg-fyelan -o table` | exists (or run §2) |
| SSH key | `az vm show -g rg-fyelan -n fyelan-game --query 'networkProfile' -o json` | a NIC; `~/.ssh/id_ed25519` is the key `az vm create` installed |

The subscription is an **Azure free trial** (30 days, credit, `spendingLimit: On`). When the credit
runs out or the 30 days are up, the subscription is disabled and its resources go with it —
`spendingLimit: On` means it stops, it does not start billing the card. Treat Azure as a *temporary*
host with the same expiry problem evroc had, not as the permanent one. The permanent pieces are the
Worker, D1 and the DNS record, all on Cloudflare.

## 2. Create the infrastructure

`scripts/azure/provision.sh` is the whole of it: resource group, static public IP, NSG (22, 80,
443), the VM, and the NIC/NSG association. That last step matters: `az vm create --nsg-rule NONE`
makes an empty deny-all NSG of its own, and the script swaps it for the one that allows the ports.

```bash
az login --tenant <tenant-id>
bash scripts/azure/provision.sh     # or chmod +x and run it directly
# ... prints "public IP: 172.160.254.192"
```

Every step is a plain `create`, so a rerun after a half-finished attempt is safe; an existing VM is
left alone.

> Azure needs a moment to propagate a new resource group, an NSG or a NIC change: the next command
> in the script can answer `ResourceGroupNotFound` / `ResourceNotFound` and succeed on a retry.
> That is eventual consistency, not a failure.

## 3. Put the runtime on the VM

One-time, on the fresh VM (the same steps as `docs/deploy-evroc.md` §5):

```bash
ssh ubuntu@<public-ip>

sudo apt-get update -qq && sudo apt-get install -y -qq ca-certificates curl git
curl -fsSL https://get.docker.com | sudo sh
sudo systemctl enable --now docker
sudo usermod -aG docker ubuntu        # log in again afterwards

git clone --depth 1 --branch main https://github.com/Joe2010x/Fyelan.git
cd Fyelan/docker
cp .env.example .env
vi .env        # GAME_IMAGE, PUBLIC_ORIGIN, ALLOWED_ORIGINS, SANDBOX_TOKEN
chmod 600 .env
docker compose pull && docker compose up -d
docker compose ps
```

A migration also copies the database — the only state the runtime has:

```bash
# on the old host
docker run --rm -v docker_fyelan-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/fyelan-db.tgz -C /data .
# copy it to the new host, then, before `docker compose up -d` on the new host:
docker run --rm -i -v docker_fyelan-data:/data alpine \
  sh -c 'cd /data && tar xzf -' < fyelan-db.tgz
```

Rooms are in-memory snapshots, so a room that is in flight during the move is lost — the same
accepted loss as a restart.

## 4. Point `play.fyelan.com` at the new IP

In Cloudflare, for `fyelan.com`, change the A record:

| Type | Name | Content | Proxy |
| --- | --- | --- | --- |
| A | `play` | `172.160.254.192` | **DNS only** (grey cloud) |

Keep it grey: Caddy validates `play.fyelan.com` over HTTP-01, and an orange cloud in front of it
changes what Caddy sees. The `wrangler` OAuth token has `zone (read)` but **not `dns (write)`**, so
this one is a dashboard edit (or add the `dns (write)` scope and use the API).

Then watch Caddy get a new certificate:

```bash
ssh ubuntu@<public-ip> 'cd ~/Fyelan/docker && docker compose logs -f caddy'
# certificate obtained successfully / serving initial configuration
```

`docker compose up -d --force-recreate caddy` if it does not pick the change up on its own (a
single-file bind mount keeps the old inode — that is what the deploy job's force-recreate is for).

**Measured on 2026-12-31 — the ACME backoff has to be reset by hand.** Caddy starts trying for the
certificate the moment it boots, and while the A record still points at the old host every attempt
fails against that host (`194.14.81.212: Invalid response from …
/.well-known/acme-challenge/…: 404`). By the time DNS changes it has backed off: the log shows
`attempt: 6, retrying_in: 600`, i.e. ten minutes between tries, and until one succeeds the
handshake fails with a TLS error so the site looks down. Changing the record is not enough — force
the retry once DNS is right:

```bash
ssh ubuntu@<public-ip> 'cd ~/Fyelan/docker && docker compose up -d --force-recreate caddy'
# ~7 s later: "authorization finalized", "certificate obtained successfully"
```

The first successful attempt after the recreate is the one that matters; after that the certificate
is on the `caddy_data` volume and renewals are automatic.

> Do the DNS edit **before** the first boot of Caddy if you can: a VM created after the record
> already points at it gets the certificate on its first try and never enters the backoff.

Nothing else moves: `PUBLIC_ORIGIN`, `ALLOWED_ORIGINS`, `PLAY_URL` and `SESSION_VERIFY_URL` are all
still the same names. **The domain was never the host**, which is why this migration needs no
Worker change and no rebuild of the site.

## 5. Verify

From a machine that is not the VM:

```bash
dig +short play.fyelan.com                 # the new IP, not 194.14.81.212
curl -sS https://play.fyelan.com/healthz   # {"ok":true,...}
curl -sS https://play.fyelan.com/catalogue # lists gomoku AND mastermind
curl -sS -X POST https://play.fyelan.com/rooms -H 'content-type: application/json' \
     -d '{"gameId":"gomoku"}'              # {"code":"XXXXX"}
```

Then the real one: open `https://fyelan.com/r/<code>` in two different browsers and play a round,
and confirm a signed-in socket is still a user rather than a guest (a `SESSION_VERIFY_URL` that is
wrong degrades silently — P39 in `docs/engineering-notes.md`). The WebSocket checks are in
`docs/deploy-evroc.md` §6 and apply unchanged.

## 6. Updating the deployment

The `deploy` job in `.github/workflows/image.yml` SSHes to `VM_HOST` on every push to `main`,
rewrites `GAME_IMAGE` in `~ubuntu/Fyelan/docker/.env` and recreates the containers. Pointing it at
Azure means editing **three** repository secrets (GitHub → repo → Settings → Secrets and variables →
Actions) and nothing in the repo:

| Secret | evroc value today | Azure value | Why |
| --- | --- | --- | --- |
| `VM_HOST` | `play.fyelan.com` | **`172.160.254.192`** | the IP, not the name — the name still resolves to evroc until §4 changes the A record |
| `VM_KNOWN_HOSTS` | evroc's host key line | **the three lines in §6.1** | `VM_KNOWN_HOSTS` pins the host key; the old value would not match the new host |
| `VM_SSH_KEY` | the `fyelan_deploy` private key | **unchanged** | the same key must be authorised on the new VM first — §6.2 |
| `VM_USER` | `ubuntu` | **unchanged** | the Azure VM's admin user is `ubuntu` |

Order matters: `VM_KNOWN_HOSTS` and the authorised key have to be in place **before** `VM_HOST`
changes, or the first deploy after the switch fails on a host-key or auth error rather than a real
problem.

### 6.1 `VM_KNOWN_HOSTS` — the exact value

`ssh-keyscan` from an old Git-for-Windows OpenSSH can fail here (the Azure VM offers the
`sntrup761x25519-sha512` KEX that build does not know), so take the keys from the VM itself:

```bash
ssh ubuntu@172.160.254.192 'for f in /etc/ssh/ssh_host_*_key.pub; do printf "%s %s\n" 172.160.254.192 "$(cut -d" " -f1-2 $f)"; done'
```

That prints three lines — ecdsa-sha2-nistp256, ssh-ed25519, ssh-rsa — one per host key. Paste all
three as the new `VM_KNOWN_HOSTS` value (one per line, nothing else in the secret):

```
172.160.254.192 ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBKJhkFGl+g4kOLAHeLJsCHsJpcG3QbL1Ypw8Ti4W1tdJGDyFIjF79Qumcjunszz7VPciBJrb8w4KY328Rq3z5AM=
172.160.254.192 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINSIkB8FENrh+keP2UyuoSAd9Y+lRpt4F31ncZBxWm/s
172.160.254.192 ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCX0iP7K5WBW8uayVX2PPo9luluy2Z6UE8WRJl7zkloixagLdxXUqKt+YXu561pkUbOzODCj4ApRyVsWcFsiPXS72jSXiZGQKAuiCA6dOv3LdgZqaG+1GaYkbb3UiaeVq113WL1aMrMlM/wPDkrlxnHnoTfAr9R4l3w7EsQ9NNhHdCsGKdsM6ER2m/WtY3W8KHObhxOM/56g49tVuITmaDOmDXBki88YFSOwqhggwVEA5HUuupsfZyY1BPIA6VgDreDwIHs+hZOT0o5o8uVgRU0zVzTyO814G14YBHlGkPwpi8yHEJuQYMBubHjpZuMGnJMfBXWRIfTig70fCZ90boB5sZ3QfPoqFIYtEJpmBp24e5PRBsE07YaPvpONoshS7UcKfcLxR8d0dKP9RYPaSnalr0h6qbpMW06Fj2eInUDtOrtZKwOnNUDOokJpARdRP12O1fm0pPNbmBIKCJDXkexFjRoGEgk+er8bFVJAnrebNZVc8h+MJNtDyihIV/X2qs=
```

(Re-run the command above if the VM is ever rebuilt — its host keys are generated at first boot.)

### 6.2 `VM_SSH_KEY` — authorise the CI key on the new VM

The `fyelan_deploy` **private** key is not on this development machine (`fyelan-HANDOFF.md` §0: it
was never in the handoff bundle), so you cannot re-install it from here — but the job only needs
the matching **public** key in the new VM's `~ubuntu/.ssh/authorized_keys`. The evroc VM has two
keys in that file: the handoff key (`fyelan-handoff` bundle) and the CI key. The CI one is:

```bash
# on evroc, list what is authorised
ssh ubuntu@play.fyelan.com 'grep -o "ssh-ed25519 [^ ]*" ~/.ssh/authorized_keys'
# ...two lines: the handoff key and the CI key

# on the Azure VM, append the CI key (already done, 2026-12-31)
ssh ubuntu@172.160.254.192 'echo "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIP/wbWvf8U6M5cqaWxyb9R6x/4xvB/GdwyB67X+gqmnJ" >> ~/.ssh/authorized_keys'
```

The Azure VM's `authorized_keys` now holds three keys: `id_ed25519` (the one `az vm create`
installed), the handoff key, and the CI key — so whichever of those the `VM_SSH_KEY` secret holds,
the deploy job can log in.

> Caveat: `VM_SSH_KEY` cannot be read back from here, so the assumption is that it is the
> `fyelan_deploy` key the evroc VM has (docs/deploy-evroc.md §11 says so). If the first Azure
> deploy fails with `Permission denied (publickey)`, that is the reason: add whatever public key
> matches the secret to `authorized_keys` instead.

After the secrets and the key are in place, the next push to `main` deploys to Azure. Verify from a
public run: the job's "Verify the live runtime" step curls `https://play.fyelan.com/healthz`, which
only passes once DNS (§4) also points at Azure. Until then, the deploy job will reach the right VM
but `curl` will hit evroc — fix the A record first or read the deploy step's own output instead.

> **Until `VM_HOST` changes, every push to `main` still deploys to evroc.** That is fine while both
> hosts exist (they run the same image); it starts failing once evroc is torn down
> (`deploy-evroc.md` §8). Since evroc stays paid up until the end of February, there is no rush —
> but do the switch before that credit runs out.

## 7. The model gateway is a different evroc product

Stopping the evroc VM does **not** stop the design LLM. `https://models.think.evroc.com` is evroc's
inference service (`evroc think` — its own API keys, models and instances), not a process on the
VM. Measured 2026-12-31, after `evroc compute virtualmachine update fyelan-game --running=false`:
`POST /v1/chat/completions` still answered `200` with `google/gemma-4-26B-A4B-it`.

The Worker reaches it with three env vars (`src/design-llm.js` reads them): `EVROC_LLM_API_KEY`
(a secret), `EVROC_LLM_URL` (default `https://models.think.evroc.com`) and `EVROC_LLM_MODEL`
(`google/gemma-4-26B-A4B-it`; codegen uses `EVROC_CODEGEN_MODEL=openai/gpt-oss-120b`). The call is
plain OpenAI-compatible — `POST {base}/v1/chat/completions` with `Authorization: Bearer <key>` —
which is why the provider can in principle be swapped with env vars alone.

### Moving it to Azure OpenAI — what was measured

An account exists: **`fyelan-openai`** in `rg-fyelan`, endpoint
`https://fyelan-openai.openai.azure.com/`, with **`gpt-4o` (2024-11-20) deployed** (`Standard`,
capacity **40** = 40,000 TPM since 2026-12-31, raised from 10) and a `200` on a test completion.
Its context window is 128k; Hermes is set to `context_length: 128000`.

What was learned doing it:

- `Microsoft.CognitiveServices` has to be registered first (`az provider register -n
  Microsoft.CognitiveServices`); on this subscription it stayed `Registering` for a few minutes.
- **Only `Standard` SKU has quota.** The `GlobalStandard` deployments everyone copies from the
  docs fail with `InsufficientQuota` (limit 0) — `OpenAI.Standard.gpt-4o` is 50 and
  `OpenAI.Standard.gpt-4o-mini` is 200. Check with:
  `az cognitiveservices usage list --location swedencentral -o json | grep -i gpt-4o`
- `gpt-5` / `gpt-5-mini` are `GlobalStandard`-only here, so they cannot be deployed on this
  subscription at all. `gpt-4o-mini`'s listed version (2024-07-18) is `Deprecating` — a new
  deployment is refused — while **`gpt-4o` 2024-11-20 (Legacy) deploys fine**. Verify a version's
  `lifecycleStatus` before choosing it.
- The last `deployment create` with `GlobalStandard` failed with `715-123420 unusual activity`,
  which is a rate/risk-control answer, not a quota one.

**Switching the Worker to Azure is three secrets, no code change** (the support was added
2026-12-31, `src/design-llm.js` `resolveProvider`):

| Secret | Value |
| --- | --- |
| `AZURE_OPENAI_ENDPOINT` | `https://fyelan-openai.openai.azure.com` |
| `AZURE_OPENAI_API_KEY` | `az cognitiveservices account keys list -n fyelan-openai -g rg-fyelan --query key1 -o tsv` |
| `AZURE_OPENAI_DEPLOYMENT` | `gpt-4o` |

`EVROC_LLM_API_KEY` stays set: `resolveProvider` picks Azure when **both** endpoint and key are
present, otherwise the evroc block. Remove the Azure pair and the evroc gateway is used again, with
no code change — that is the revert path. (`AZURE_OPENAI_API_VERSION` is optional, default
`2024-10-21`.)

Two differences the code has to bridge, both measured:

- Azure wants `api-key: <key>` instead of `Authorization: Bearer <key>`, and its URL is
  `{endpoint}openai/deployments/{deployment}/chat/completions?api-version=…` — the "model" is the
  **deployment name**. `requestCompletion` builds both, per provider.
- Azure is **stricter**: an unknown request field is a `400`, not ignored —
  `Unrecognized request arguments supplied: chat_template_kwargs, reasoning_effort`. The Azure body
  therefore carries only `model`, `messages`, `temperature`, `max_tokens`. (The comment in the
  code that said an unsupported provider ignores those fields was wrong for Azure; gpt-4o also has
  no `reasoning_effort` / thinking switch at all.)

`tests/design-llm.test.js` covers the Azure request shape, the missing-vLLM-fields rule, the probe
and the evroc fallback (`36` tests in that file).

### Using the same key in Cline and Hermes

The key is the Azure OpenAI resource key, not an app secret — the same three values work in any
OpenAI-compatible tool:

| | value |
| --- | --- |
| endpoint | `https://fyelan-openai.openai.azure.com` |
| deployment (the "model") | `gpt-4o` |
| api version | `2024-10-21` |
| key | `az cognitiveservices account keys list -n fyelan-openai -g rg-fyelan --query key1 -o tsv` |

**Cline** (VS Code extension, `openai-compatible` provider — `azureApiVersion` is the field it
documents for this): Settings → API Provider = **OpenAI Compatible**, Base URL
`https://fyelan-openai.openai.azure.com/openai/deployments/gpt-4o` (it must end at the deployment —
Azure keys its URL by deployment, not by a model in the body), Azure API Version `2024-10-21`,
API Key = the key, Model ID `gpt-4o`. Cline's `~/.cline/data` holds the provider in
`globalState.json` (`openAiBaseUrl`, `azureApiVersion`, `planModeApiModelId`) and the key in
`secrets.json` (`openAiApiKey`) — the extension writes those itself when the settings are saved.

**Hermes** (`%LOCALAPPDATA%\hermes\config.yaml`): its provider list has a first-class
`azure-foundry` entry. Either point the existing `custom` block at
`base_url: "https://fyelan-openai.openai.azure.com/openai/deployments/gpt-4o"` (plus
`azureApiVersion`), or switch to the documented Azure shape:

```yaml
model:
  provider: "azure-foundry"
  base_url: "https://fyelan-openai.openai.azure.com/openai/v1"
  auth_mode: "entra_id"      # or api_key from .env
  default: "gpt-4o"
```

`auth_mode: entra_id` uses the `az login` credential this machine already has — no key to paste.
Both tools currently point at `https://models.2hero.dev/v1` (`deepseek-v4-flash`); switching them
is their own setting, not this repo's.

#### Three traps that cost an evening (2026-12-31)

1. **The name must be the deployment, not the model+version.** Hermes was set to
   `model.default: "gpt-4o-2024-11-20"` (the Azure "model" spelling) and `gpt-4` — both
   `404 DeploymentNotFound` ("The API deployment for this resource does not exist"). The
   deployment here is called **`gpt-4o`**. `GET /models` succeeds (`230 models` in the log) so the
   key/endpoint are right and only the name is wrong.
2. **Capacity 10 is 10,000 TPM — one Hermes turn exhausts it and comes back `429`.** The
   deployment's `rateLimits` are `request 10 / 10 s` and `token 10000 / 60 s`. Hermes sends ~6k
   tokens per turn and, on top of it, an auxiliary `title_generation` and a `vision auto-detect`
   call — so a single turn is already over the minute's budget; the log ends with
   `HTTP 429: Your requests to gpt-4o for gpt-4o in swedencentral have exceeded token rate limit`
   after all 3 attempts, and the app's own `gpt-4o` calls share that same 10k.
3. **Raising the capacity was blocked by Azure's risk control — but only for a while, and only
   for creates.** The subscription quota was 10/50 (40 free) and every write answered
   `(715-123420) Our system has detected this request as unusual activity for your account` —
   `deployment create` with capacity 40, an ARM `PATCH` on the deployment, even
   `deployment create gpt-4o-2`. `gpt-4o-mini`, the one model with a big quota (200), is
   `ServiceModelDeprecated` since 2026-03-31 and cannot be deployed at all.

   **The block lifted for PATCH about 40 minutes later** (2026-12-31, after several retries):

   ```bash
   az rest --method patch \
     --url 'https://management.azure.com/subscriptions/<sub>/resourceGroups/rg-fyelan/providers/Microsoft.CognitiveServices/accounts/fyelan-openai/deployments/gpt-4o?api-version=2024-10-01' \
     --body '{"sku":{"name":"Standard","capacity":40}}' \
     --headers 'content-type=application/json'
   ```

   → `cap=40`, rate limits `request 40 / 10 s` and `token 40000 / 60 s`. Two ~8k-token calls in a
   row then answered `200` (the third was `429`), so 40k TPM is ~4-5 such prompts a minute — a
   Hermes turn (~6k) fits comfortably, and the Worker's short design turns are nowhere near it.

   **`deployment create` stayed blocked** after that: `gpt-4.1`, `gpt-5.1`, a second `gpt-4o`
   deployment, an AIServices account's `gpt-oss-120b`/`phi-4` — all still `715-123420`, even on a
   freshly created `AIServices` account. So **changing which model answers means waiting for
   CREATE to be allowed again**; changing the capacity of the deployment that exists does not.
   The AIServices account was deleted again (`AIServices.S0.AccountCount` is 1/100, a
   `kind: OpenAI` account is 1/1 — the OpenAI slot is already taken by `fyelan-openai`).

**The deadline still decides this.** Azure is a 30-day trial (ends two weeks after 2026-12-31) and
evroc's credit runs to the end of February. When both are gone the design LLM falls back to the
deterministic stub by design (`withFallback` → 503 → stub) — unless there is a long-term home for
a model by then.

## 8. Cost

The Azure free trial is a fixed credit and a clock, not a monthly bill: `az consumption budget
list` shows only the hackathon budget (`rg-are-funding-demo`). A `Standard_B2s_v2` plus a 30 GB
StandardSSD boot disk plus a static IP is small relative to the credit, but the *deadline* is what
matters here, not the amount. The `fyelan-openai` account itself is free until a deployment is
called; the `gpt-4o` deployment bills per token against the same credit.

## 9. Teardown

`az group delete -n rg-fyelan` removes the VM, the disk, the public IP and the NSG together — Azure
has no "delete the VM leaves the disk billing" trap the way evroc did (`deploy-evroc.md` §8), but it
also means there is no partial teardown: the resource group is the unit.

`scripts/vm.sh` is evroc-only (`evroc compute virtualmachine get/update`); for this host use the
`az vm` commands below. For a *pause* that keeps the disk:

```bash
az vm deallocate -g rg-fyelan -n fyelan-game     # stops compute billing; disk and IP still bill
az vm start -g rg-fyelan -n fyelan-game
```

`docker/cloud-init.yaml` is written for evroc's `evroc compute virtualmachine create
--cloud-init-user-data` (it does `usermod -aG docker ubuntu` and writes `/opt/fyelan/README`); the
Azure provisioning above installs Docker by hand in §3 instead, so no cloud-init is passed to
`az vm create`.
