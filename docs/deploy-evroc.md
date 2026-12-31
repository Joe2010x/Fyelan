# Deploying the game runtime to evroc

> **A second host exists:** `docs/deploy-azure.md` — the same runtime, image, compose file and
> Caddyfile on an Azure VM, because the runtime only depends on the three environment contracts and
> never on a cloud provider SDK (`docs/promptplay-platform.md` §3). The two documents share §3–§6:
> only the infrastructure around the containers differs, and only the DNS A record decides which
> host `play.fyelan.com` reaches.

Step 5b of `docs/promptplay-platform.md`. Everything here is copy-paste; the values are the ones
this project actually has (checked with the CLI on 2026-12-06).

> **Deployed 2026-12-06** — `https://play.fyelan.com` serves the runtime behind Caddy with a
> Let's Encrypt certificate valid to 2027-03-06.
>
> | | |
> | --- | --- |
> | VM | `fyelan-game`, zone `a`, `a1a.s` (2 vCPU / 8 GB), Stockholm |
> | Public IP | `fyelan-game-ip` → `194.14.81.212` |
> | Image | the current `main` tip in `docker/.env` — the auto-`deploy` job pins the tag on every `main` push (the D66 merge was `2e9d59b38d56`, 2026-12-27) |
> | Containers | `caddy` (80/443, the only published ports) + `game` (8080, compose network only, healthy) |
> | Still open | the site serves `main`, so `fyelan.com/r/<code>` 404s until this branch is merged and deployed |
>
> **Updated 2026-12-06 for M1-3:** `docker compose up -d` recreated `game` on the new tag and the
> volume kept its room (`persistence: /data/fyelan.db (1 room(s) restored)`). Watch out for P32 —
> `git pull` on the host answered `Already up to date` while `main` was two commits behind, so the
> host was moved with `git fetch origin main && git switch -C main FETCH_HEAD` and the tip was
> confirmed with `git log --oneline -1`.

**Shape of the deployment:** one VM, two containers. Caddy terminates TLS for
`play.fyelan.com` on 80/443 and is the only thing reachable from the internet; the runtime
container has no published port at all.

```
browser ──wss/https──> Caddy (VM :80/:443) ──> game:8080 (compose network only)
```

## 0. Prerequisites — already true on this machine

| Check | Command | Expected |
| --- | --- | --- |
| CLI installed | `evroc version` | prints `OS: darwin`, `Architecture: amd64` |
| Logged in | `evroc config current-profile` | `Current profile: default` |
| Project | `evroc config current-project` | `game-hub-a15b` |
| SSH key | `ssh-keygen -lf ~/.ssh/id_ed25519.pub` | `256 SHA256:2zA9… fyelan game-hub-a15b (ED25519)` |
| Subnets | `evroc networking subnet list` | `default-se-sto-a`, `-b`, `-c` |
| Security groups | `evroc networking securitygroup list` | includes `default-allow-web-protocols` |

`default-allow-web-protocols` already opens **TCP 80 and 443** (v4 + v6), so Caddy can obtain a
certificate without a custom security group. That is the one thing worth re-checking if TLS
misbehaves:

```bash
evroc networking securitygroup get default-allow-web-protocols | sed -n '/name: allowH/,+3p'
```

Nothing else needs to exist first: no VM, no disk, no public IP, no container registry login.

## 1. The GHCR package (public)

The image lives at `ghcr.io/joe2010x/fyelan-game:<sha>` and was **private** by default, which would
mean managing a `read:packages` token on the VM. It has been switched to public, so nothing on the
server needs a registry login.

> **Decision (temporary):** make the package public and pull it without credentials.
> The runtime image contains no secrets — everything is read from the environment, and
> `game/containment.js` fails the build if a credential-looking variable is present.
>
> **Improvement to revisit before this is a real product:** keep the package private and give the
> VM a GitHub App / PAT with `read:packages` only, stored in `/etc/docker/` on the server. Tracked
> as an open item in `docs/engineering-notes.md` §7.

### It is a package, not a repository

`fyelan-game` lives under **Packages**, never under Repositories. Direct link:

**https://github.com/Joe2010x/Fyelan/pkgs/container/fyelan-game**

(or the profile list: `https://github.com/Joe2010x?tab=packages`).

The package is **public**, so the VM pulls without credentials. To read the registry the way a
container runtime does, fetch an anonymous token first — GHCR answers `401` to a bare `/v2/…`
request **even for public packages**, so a `401` on its own proves nothing (P26):

```bash
TOKEN=$(curl -s "https://ghcr.io/token?service=ghcr.io&scope=repository:joe2010x/fyelan-game:pull" \
  | tr ',' '\n' | grep -o '"token":"[^"]*"' | cut -d'"' -f4)

curl -s -H "Authorization: Bearer $TOKEN" \
  https://ghcr.io/v2/joe2010x/fyelan-game/tags/list
# {"name":"joe2010x/fyelan-game","tags":["1bd5ae74413e", … ,"0dbe6aed64cd"]}
```

`200` and a tag list mean the package is readable by anyone; the last entry is the newest image.
That is also how to find the tag for `docker/.env`:

```bash
TAG=$(curl -s -H "Authorization: Bearer $TOKEN" \
  https://ghcr.io/v2/joe2010x/fyelan-game/tags/list | tr ',' '\n' | tail -1 | cut -d'"' -f2)
echo "GAME_IMAGE=ghcr.io/joe2010x/fyelan-game:$TAG"
```

If it is ever private again, the same request returns `401` after the token step, and the real
proof is the VM: `docker pull ghcr.io/joe2010x/fyelan-game:<tag>` must succeed without a login.

Changing visibility lives on the package page, **not** in the repository's Settings (there is no
Packages section there): **Package settings** → **Danger Zone** → **Change visibility**.


## 2. Boot disk and public IP

```bash
# Stockholm, zone a. The stock Ubuntu image already has the compose plugin available via cloud-init.
evroc compute disk create fyelan-game-boot --zone=a --image=ubuntu.24-04.1

# A public IP is its own object; the VM references it by name.
evroc networking publicip create fyelan-game-ip
evroc networking publicip list          # note the address, e.g. 192.0.2.10
```

## 3. DNS

In Cloudflare, for `fyelan.com`, add:

| Type | Name | Content | Proxy |
| --- | --- | --- | --- |
| A | `play` | the public IP from step 2 | **DNS only** (grey cloud) |

Keep it DNS-only: Caddy validates `play.fyelan.com` over HTTP-01 and a Cloudflare proxy in front
of it changes what Caddy sees. Once the certificate exists you may turn the orange cloud on if you
prefer, but there is no need.

Verify before starting Caddy:

```bash
dig +short play.fyelan.com
```

## 4. The VM

`a1a.s` is 2 vCPU / 8 GB — far more than the 256 MB the container is allowed, which leaves room for
Caddy and the image build cache.

```bash
evroc compute virtualmachine create fyelan-game \
  --zone=a \
  --subnet=default-se-sto-a \
  --running=true \
  --compute-profile-ref=a1a.s \
  --disk=fyelan-game-boot \
  --boot-from=true \
  --public-ip=fyelan-game-ip \
  --ssh-authorized-key="$(cat ~/.ssh/id_ed25519.pub)" \
  --security-group=default-allow-ssh \
  --security-group=default-allow-egress \
  --security-group=default-allow-intra-vpc \
  --security-group=default-allow-web-protocols \
  --cloud-init-user-data="$(cat docker/cloud-init.yaml)"
```

Then wait for it:

```bash
evroc compute virtualmachine get fyelan-game | grep -E 'Ready|VirtualMachineStatus|publicIp'
```

`Ready: True` **and** `VirtualMachineStatus: Running`. Cloud-init then installs Docker in the
background; the first boot takes a minute or two.

> Skipping `--security-group` entirely means **all traffic is dropped**, including SSH. If the VM
> was created without the four groups above, recreate it — there is no partial fix worth doing.

## 5. Deploy

```bash
ssh ubuntu@play.fyelan.com          # the cloud-init key is already authorised
docker --version && docker compose version   # if this says "permission denied", log in again
                                             # (cloud-init added ubuntu to the docker group)

git clone --depth 1 --branch main https://github.com/Joe2010x/Fyelan.git
cd Fyelan/docker
cp .env.example .env
vi .env      # GAME_IMAGE: newest tag from the Image run summary; ALLOWED_ORIGINS already correct
docker compose up -d
docker compose ps
docker compose logs -f caddy        # watch it obtain the certificate
```

Caddy needs 10–30 seconds and a correct A record. When it works the log shows
`certificate obtained successfully` and `serving initial configuration`.

### Where the rooms live

`game` writes to `file:/data/fyelan.db`, which is the `fyelan-data` volume: rooms and finished
matches survive a restart, a redeploy and a `docker compose down`. Two things to know:

```bash
# back the database up (the file is small)
docker run --rm -v docker_fyelan-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/fyelan-db-$(date +%F).tgz -C /data .

# DANGER: `down -v` deletes the volume, and with it every room and every recorded match
docker compose down          # keeps the data
docker compose down -v       # wipes it
```

## 6. Verify from the Mac

```bash
curl -sS https://play.fyelan.com/healthz                     # {"ok":true,...}
curl -sS https://play.fyelan.com/catalogue | head -c 200      # lists gomoku AND mastermind
curl -sS -X POST https://play.fyelan.com/rooms               # {"code":"XXXXX"}  (Mastermind default)
curl -sS -X POST https://play.fyelan.com/rooms \
     -H 'content-type: application/json' -d '{"gameId":"gomoku"}'   # {"code":"XXXXX"}  (Gomoku)
```

Every game a page links to has to answer. An image built **before** a game was added keeps
returning `400 {"code":"unknown_game"}` for it, so `/gomoku`'s "Play with a friend" fails while
`/r` (Mastermind) still works — that is how a stale image hides. See **P35** in
`engineering-notes.md`. The container smoke (`scripts/smoke-container.js`) now creates and plays a
Gomoku room as well as a Mastermind one, so CI catches a missing game before it is deployed.

Then the real one: open `https://fyelan.com/r/<code>` in **two different browsers** (a normal
window and a private window — two tabs share `localStorage` and the second one supersedes the
first), join with two names, and play a round.

The site only reaches the runtime once the Worker knows the URL: `wrangler.jsonc` already sets
`vars.PLAY_URL = "https://play.fyelan.com"`, so deploying the Worker (merge to `main`, or
`npx wrangler deploy`) is enough. Preview deployments deliberately have no `PLAY_URL` and fall back
to their own origin.

## 7. Updating the deployment

A merge to `main` deploys itself since 2026-12-27 (§11): the Image workflow publishes the tag and
its `deploy` job updates the VM. The commands below are the manual fallback — for a rerun after a
failed job, or for a tag that was built from a branch.

```bash
# on the Mac: push, let the Image workflow publish a new tag
ssh ubuntu@play.fyelan.com
cd Fyelan && git pull
cd docker && vi .env        # new GAME_IMAGE tag  (vi: Esc then :wq = save+quit, :q! = quit without saving)
docker compose pull && docker compose up -d
docker image prune -f
```

> A new game reaches production **only when a fresh image is built and pulled** — the VM never
> rebuilds on its own, and `GAME_IMAGE` in `docker/.env` is pinned to one tag. After merging a game,
> wait for the Image workflow to publish the tag, bump `GAME_IMAGE`, then re-run the section 6
> checks and confirm `/catalogue` lists **every** game (e.g. `gomoku` *and* `mastermind`).

## 8. Cost, pausing and teardown

Measured on 2026-12-06 after ~2.5 h of a running `a1a.s` VM: **€0.09 total** — Compute €0.07,
Networking €0.01, Storage €0.01. That extrapolates to roughly **€20–30 per month**, so the €100
credit is months of headroom: there is no reason to switch the VM off between sessions.

> **Stopped 2026-12-31** — the runtime moved to the Azure VM (`docs/deploy-azure.md`), DNS went with
> it and `play.fyelan.com` no longer reaches this host. The VM is `Stopped`, so compute stopped
> billing; **the boot disk and the public IP are still billed** until they are deleted. Teardown is
> the three `delete` commands below; the credit runs to the end of February, so there is no hurry —
> but unchecked they keep spending it.
>
> Stopping a VM does **not** touch the model gateway: `models.think.evroc.com` is a different evroc
> product (`evroc think`), not something running on this VM. The design LLM kept answering after
> this host was stopped.

Pausing goes through `update`, because **the CLI has no `stop` / `start` subcommand** (P30):

```bash
evroc compute virtualmachine update fyelan-game --running=false   # stop
evroc compute virtualmachine update fyelan-game --running=true    # start
```

Cloud-init does **not** run again after a start, so Docker and the compose project survive; both
containers come back by themselves in ~30–40 s. `scripts/vm.sh status|start|stop|ssh` wraps all of
this so the flags do not have to be remembered.

Teardown deletes the three chargeable objects **separately** — deleting the VM leaves the disk and
the public IP behind, still billing:

```bash
evroc compute virtualmachine delete fyelan-game
evroc compute disk delete fyelan-game-boot
evroc networking publicip delete fyelan-game-ip
```

Also remove the DNS record. Rooms are in memory, so nothing is lost that was not already gone.

## 9. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `ssh: connect … Connection refused` right after creating the VM | sshd has not started yet; cloud-init is still running | wait 30–60 s, then `cloud-init status --wait` once inside |
| `nc -z` says 22/80/443 are open but `curl` gets `Connection reset` | the public IP answers the handshake for allowed ports even when nothing listens | trust an application-level check (`curl`), never a port probe (P27) |
| a manual WebSocket test returns `404` | `curl` negotiated HTTP/2, where `Upgrade` means nothing | add `--http1.1`; with the right `Origin` it answers `101` (P28) |
| `curl: Could not resolve host` just after adding the record | the resolver cached the earlier NXDOMAIN | check with `dig @1.1.1.1`, test with `curl --resolve play.fyelan.com:443:<ip>` |
| `ssh: connect … Connection refused` | no security group / VM not running | check the four `--security-group` flags, `evroc compute virtualmachine get` |
| `permission denied (publickey)` | wrong key, or the VM was made with a different one | the key is fixed at creation; recreate the VM with `~/.ssh/id_ed25519.pub` |
| Caddy: `no such host` | A record missing or not propagated | `dig +short play.fyelan.com` |
| Caddy: timeout during the ACME challenge | TCP 80 blocked, or Cloudflare proxy is on | use the DNS-only (grey cloud) record; confirm `default-allow-web-protocols` |
| `pull access denied … fyelan-game` | the package went private again | step 1, then `docker login` on the VM |
| `error: required variable GAME_IMAGE is missing` | no `docker/.env` next to `compose.yaml` | `cp .env.example .env` in `docker/` |
| Room page loads but has no colours | `/catalogue` blocked, or the Worker has no `PLAY_URL` | check `curl https://play.fyelan.com/catalogue`, then redeploy the Worker |
| "Play with a friend" on `/gomoku` shows "Could not create a room", but `/r` still makes rooms | the runtime image predates `games/gomoku`, so `POST /rooms {gameId:"gomoku"}` answers `400 unknown_game` | rebuild the image from `main` and redeploy (P35); `/catalogue` must list `gomoku` |
| Handshake fails with 403 in devtools | `ALLOWED_ORIGINS` missing the page origin | the browser's `Origin` is `https://fyelan.com`, not the runtime host |
| Host `git pull` says "Need to specify how to reconcile divergent branches", or `git log origin/main..HEAD` errors `unknown revision` | the deploy clone was made single-branch, so it has **no `origin/main`** tracking ref and `main` has no upstream — `pull` cannot compare | `git fetch origin main && git switch -C main FETCH_HEAD` (P32), or repair it once: `git config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*' && git fetch origin --prune && git branch -u origin/main main && git config pull.ff only` |
| Stuck at a screen full of `~` lines / can't type a command (`vi`) | the runbook's `vi .env` opened the `vi` editor | press `Esc`, then type `:wq` + Enter to save or `:q!` + Enter to quit without saving — you are back in the shell |
| Container restarts in a loop | `read_only` root and something wants to write | `docker compose logs game`; the runtime only needs `/tmp` |

## 10. Acceptance (step 5b)

Verified on 2026-12-06 against the live deployment:

- [x] `https://play.fyelan.com/healthz` answers with a valid certificate (Let's Encrypt, to 2027-03-06)
- [x] `POST /rooms` over HTTPS returns a code (`{"code":"LQLDC"}`)
- [x] `docker compose ps` reports `game` healthy and `caddy` up, both `restart: unless-stopped`
- [x] the runtime publishes no host port: `game` shows only `8080/tcp`
- [x] a WebSocket upgrade over TLS with `Origin: https://fyelan.com` returns `101 Switching Protocols`
- [x] the same upgrade with `Origin: https://evil.test` returns `403` (P24 holds in production)
- [x] a full two-player round runs inside the compose network (L6 smoke, `ok`)
- [ ] two browsers join the same room and finish a round — needs two human browsers
- [ ] `sudo reboot` → both containers come back on their own (rooms are in-memory, so an in-flight
      match is lost — accepted until step 6)
- [ ] `fyelan.com/r/<code>` works end to end — blocked on merging this branch and deploying the
      Worker, which is where `PLAY_URL` lives

## 11. Auto-deploy from GitHub Actions — one-time setup checklist

**Wired and running (first run 2026-12-27, image `2e9d59b38d56`):** a push to `main` builds the
image, containment-checks and smokes it, pushes it to GHCR, and then the `deploy` job at the bottom
of `.github/workflows/image.yml` SSHes to the VM, points `GAME_IMAGE` at the new tag and recreates
`game`, `sandbox` and `caddy`, and verifies `/healthz`, `/catalogue` (gomoku) and a new room.
Feature branches keep building images but never deploy. The checklist below is the record of how the
secrets and the environment were set up; **§7 is now the fallback for a manual redeploy**, not the
normal path.

### Why the order matters
The `deploy` job reads repository Secrets; a job that references a missing secret fails on `main`.
So create the **key and Secrets first**, then add the job. Sequence:

1. **Create a dedicated deploy key** on the Mac (separate from your personal key, no passphrase):
   ```bash
   ssh-keygen -t ed25519 -C "fyelan-deploy" -f ~/.ssh/fyelan_deploy -N ""
   ```
2. **Install the public key on the VM and prove it works**:
   ```bash
   ssh-copy-id -i ~/.ssh/fyelan_deploy.pub ubuntu@play.fyelan.com
   ssh -i ~/.ssh/fyelan_deploy ubuntu@play.fyelan.com 'id && docker compose version'
   ```
   - `id` must list the `docker` group, or the deploy needs `sudo` — add once with
     `sudo usermod -aG docker ubuntu`, then reconnect.
   - Pin the host key so CI cannot be MITM'd:
     ```bash
     ssh-keyscan -H play.fyelan.com 2>/dev/null > ~/fyelan_known_hosts; cat ~/fyelan_known_hosts
     ```
3. **Add repository secrets** — GitHub → repo → Settings → Secrets and variables → Actions →
   *New repository secret*:

   | Secret | Value |
   | --- | --- |
   | `VM_HOST` | `play.fyelan.com` (or `194.14.81.212`) |
   | `VM_USER` | `ubuntu` |
   | `VM_SSH_KEY` | the whole **private** key (`~/.ssh/fyelan_deploy`, the `BEGIN…END` lines) |
   | `VM_KNOWN_HOSTS` | the pinned line(s) from `ssh-keyscan` above |

   Recommended: add an **Environment** named `production` with a required reviewer, so the deploy
   waits for one click (semi-automatic) instead of going straight to prod.
4. **Only now** add the `deploy` job to `.github/workflows/image.yml` (it consumes those four
   secrets, runs `needs: image`, and `if: github.ref == 'refs/heads/main'`).

### Security baseline
- One purpose-built key, revocable: delete its line from `~ubuntu/.ssh/authorized_keys` to stop CI
  deploys immediately.
- Restrict it in `authorized_keys`, e.g. prefix
  `restrict,no-port-forwarding,no-agent-forwarding,no-x11-forwarding `.
- Harden sshd: `PasswordAuthentication no`, `PubkeyAuthentication yes`; add `fail2ban`.
- `docker/.env` stays untracked; the job only `sed`-edits `GAME_IMAGE` — never commits the file.
- The image package is public, so the VM pulls with no registry credentials.

### What the job will do (once the secrets exist)
`needs: image` · `if: github.ref == 'refs/heads/main'` · one deploy at a time (concurrency group):
```
ssh $VM_USER@$VM_HOST
  cd ~/Fyelan && git fetch origin main && git switch -C main FETCH_HEAD
  cd docker && sed -i 's#^GAME_IMAGE=.*#GAME_IMAGE=<registry>/fyelan-game:<sha12>#' .env
  docker compose pull && docker compose up -d && docker image prune -f
curl -fsS https://play.fyelan.com/healthz
curl -fsS https://play.fyelan.com/catalogue | grep -q '"id":"gomoku"'
```
`<sha12>` is `${GITHUB_SHA::12}` (the same tag the Image job pushes); roll back by pointing
`GAME_IMAGE` at an older tag.

### Not covered here
The **site** (the Worker that serves `/r`, the sound and the animation) is a separate deploy target.
With Cloudflare's Git integration it auto-deploys on `main`; otherwise add a `npx wrangler deploy`
step. "Merge → everything automatic" needs both this runtime job and the Worker deploy.

