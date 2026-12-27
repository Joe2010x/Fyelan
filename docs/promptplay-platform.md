# PromptPlay Platform — design notes

**Status:** draft for review · **Branch:** `feature/game-platform` · **Scope:** the portable game runtime behind Venture 01 (PromptPlay).

This document records the decisions behind the game platform *before* any runtime code
lands. It exists so each later step can be reviewed against something written down.

Operational counterpart: **`docs/engineering-notes.md`** — decisions `D1`–`D14`, the pitfall
list, per-step acceptance checklists, and the procedure for resuming after a context switch.

## 1. What we are building

The site already promises this on `/`:

> Prompt an LLM to generate custom mechanics, twists, and scoring rules on demand.
> Launch the game in an isolated sandbox or ephemeral container with one click.
> Get an instant room link to invite friends, play together, or remix games shared by others.

So the product is a **game host**, not a single game:

- a **catalogue** of games, of which some are built in and some are authored by players,
- a **room link** — `fyelan.com/r/<code>` — that anyone can open and play,
- a **runtime** that runs one authoritative match per room and keeps every client in sync.

Mastermind (from the earlier `Master-mind-frontend` / `Master-mind-backend` projects) is the
first built-in game. It is *a* game in the catalogue, never *the* platform.

### Non-goals for the first milestone

- LLM game generation (PromptPlay's headline feature) — the contract it will plug into is
  designed here, and the model gateway is in place (`promptplay/llm.js`: a swappable provider with a
  deterministic stub and a fallback chain), but no live model is called yet (2b — it needs a key and
  the evroc side).
- Player-authored code execution. Only built-in, trusted games run in milestone 1.
- Match replay, leaderboards, achievements, 3D avatars, payments.

## 2. Three layers

| Layer | Owns | Changes | Lives in |
| --- | --- | --- | --- |
| **Rules** (a game plugin) | scoring, legality, win conditions | rarely; versioned per game | `games/<id>/` — immutable per version |
| **Room** (session state machine) | who is in the room, which match, presence | every few seconds | `game/` runtime, memory + snapshots |
| **Connection** (transport) | sockets, heartbeats, reconnect, fan-out | every few hundred ms | `game/server.js` |

Keeping these apart is what makes both portability and the plugin catalogue possible:
rules are pure data/functions, the room machine is pure state transitions, and only the
transport layer knows about sockets.

```
browser ──wss──> game runtime (container, evroc) ──> session verify ──> fyelan.com/api/auth
   │                     │
   └──https──> Cloudflare Worker ──> static assets + Better Auth (D1)
```

## 3. Hosting and portability

Target host: **evroc** (30-day credit). Azure student credit is the fallback.
Cloudflare stays where it already is — static assets and Better Auth.

The rule that makes migration a config change instead of a rewrite:

> **The runtime must never import a cloud provider SDK.** It may only depend on these
> three environment contracts.

| Contract | Shape | Portable replacement |
| --- | --- | --- |
| `SESSION_VERIFY_URL` | `GET <url>` with the caller's cookie or `Authorization` header → `{ user: { id, name } }` or 401 | any auth service, incl. a local stub |
| `DATABASE_URL` | `file:` SQLite path, or a Postgres URL | any host's disk / managed Postgres |
| `PUBLIC_ORIGIN` | scheme+host the runtime is reachable at | any domain |

The reference implementation is the Worker's `GET /api/session` (`src/session.js`): `{ user: { id, name } }`
or a 401. Production sets a `.fyelan.com` session cookie so `play.fyelan.com` receives it; localhost and
worker previews keep the default host-only cookie.

Consequences, all deliberate:

1. **No Durable Objects, KV, R2 or Queues for room state.** Rooms live in the container's
   memory and are snapshotted to `DATABASE_URL`. That is what makes `docker compose up`
   on a plain VM equivalent to production.
2. **The frontend learns the runtime URL from one value.** `GET /api/play/config` on the
   Worker returns `{ playUrl }`. Moving hosts = one `vars` entry in `wrangler.jsonc`, or
   delete the Worker entirely and serve the same value from the runtime.
3. **The Worker only proxies; it does not implement game logic.** If Cloudflare
   disappears, only `src/index.js` changes.

### dev / preview / production matrix

| | runtime location | database | auth |
| --- | --- | --- | --- |
| local | `npm run game` — no Docker on the dev machine, see §14 | SQLite file in `./data` | session stub, or `wrangler dev` |
| preview | evroc VM, one container | SQLite volume | `BETTER_AUTH_URL` = preview worker |
| production | one evroc VM (step 5b): Caddy on 80/443 + the runtime container, no published port | in memory (snapshots are step 6) | `https://fyelan.com` |

## 4. The game plugin contract

A game is a directory. No rebuild, no new deploy, no schema migration to add one:

```
games/mastermind/
  manifest.json      metadata, limits, config defaults, player count
  engine.js          the rules — pure functions, no IO, no clock, no randomness
  ui.json            what the client renders (v1: declarative, no scripts)
```

`manifest.json`:

```json
{
  "id": "mastermind",
  "runtime": 1,
  "name": "Code Breaker",
  "summary": "Guess the hidden four-colour code in as few attempts as possible.",
  "author": { "type": "builtin", "id": "fyelan" },
  "players": { "min": 1, "max": 8 },
  "limits": { "maxAttempts": 10, "matchSeconds": 300, "rematchSeconds": 5 },
  "config": { "slots": 4, "colors": 6, "allowRepeats": true },
  "ui": "ui.json"
}
```

`engine.js` exports exactly this surface. Everything is a pure function of
`(state, input, now, rng)` so a whole match can be exercised in milliseconds:

```js
createState({ manifest, playerIds, rng, now, secret? })  // -> state (holds the secret)
applyMove(state, { playerId, move, now })                // -> { state, events } | { error }
enlist(state, playerId)                                  // -> { state, events } — late arrival
retire(state, playerId, now)                             // -> { state, events } — gone for good
tick(state, now)                                         // -> { state, events } — deadline only
view(state, viewerId)                                    // -> client-safe projection
isFinished(state)                                        // -> boolean
summary(state)                                           // -> result for history / replay
```

`now` and `rng` are mandatory arguments, never defaults: the rules may not read the clock or
call `Math.random()` (D6). `tick` carries the only time-driven transition, so `isFinished` stays
a pure state check and tests move time by passing a different `now`.

`enlist` and `retire` exist because presence belongs to the room (§7) but the player list belongs
to the match: a late arrival must be able to guess, and a leaver must not keep a match alive
forever. Both are no-ops on a finished match.

**`view()` is the security boundary.** The secret never leaves the server; the old
`Master-mind-backend` only revealed `Combination` when a winner existed, and we keep that
rule but enforce it in one place instead of in the status endpoint. A rule that ships a
new field cannot leak it by accident.

`runtime: 1` versions the contract. A game declaring a version the runtime does not
implement is refused at load time rather than being run in a half-working state.

### Client (browser) runtime — `runtime: "browser-1"`

Not every game is a room. A real-time single-player run cannot be driven by the turn-based
`applyMove` above, and the long-term goal is a set of **built-in games that keep working when the
docker runtime and the LLM are down** — the fallback tier. Those are *browser-hosted*: served by the
static site itself, no runtime and no network. They get their own small contract so they stay
plugins rather than one-off pages (D18):

```
scripts/games/<id>/
  <id>.js            manifest + pure engine + mount()   (UMD, loaded as a plain <script>)
  (the page lives at <id>/index.html)
scripts/games/catalog.js   the list /play renders and the tests validate
```

- `host: "browser"` + `runtime: "browser-1"` sit beside the server's `runtime: 1` and share the
  manifest keys (`id`, `name`, `summary`, `author`, `players`, `mode`). `scripts/games/catalog.js`
  is the single menu; adding a game is a package plus one catalogue entry, never an edit to shared
  code (the D3 spirit, one tier down).
- The engine is still **pure and injected** in the D6 sense: `createState()`,
  `step(state, dt, rng)`, `isFinished(state)`, `score(state)`, `summary(state)`. `dt` and `rng` are
  arguments, never `Date.now()`/`Math.random()` inside the rules, so a whole run is reproducible in
  `node --test`.
- Only `mount(doc, win)` touches the DOM, the canvas, the clock, `Math.random` and audio — the
  same split `scripts/room.js` uses, so the pure half is testable without a browser.
- `tests/game-catalog.test.js` asserts every browser game exports the engine surface, that its
  catalogue manifest matches the engine's, and that its page exists — the catalogue cannot silently
  rot as it grows toward the 10–20 built-in fallback games.

These run entirely from Cloudflare's static assets. That is the point: with the runtime container
gone, `/play` still lists them and each one still plays.

## 5. Isolation tiers

Three tiers, escalated only as far as the trust level requires. This is where the
`VultreAgentRuntime` hardening is borrowed — for tier 3 only, because paying container
startup on every trusted room is waste.

| Tier | Source | Runs as | Guards |
| --- | --- | --- | --- |
| 1 | built-in (`author.type: "builtin"`) | in-process, pure functions | move validation, `maxAttempts`, match deadline, output size caps |
| 2 | declarative (`manifest.json` + `ui.json` only) | in-process, data only | JSON schema validation, no code paths |
| 3 | player-authored / LLM-generated engine code | **own container per game version** | the full Vultre set, below |

Tier 3 container flags, copied from `VultreAgentRuntime/runner/run.sh` and adapted (a game
needs an inbound socket, so `--network none` becomes an internal network reachable only by
the room gateway):

```
--read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777
--memory 256m --memory-swap 256m --cpus 0.5 --pids-limit 64
--cap-drop ALL --security-opt no-new-privileges --user 65532:65532
--log-driver none          # logs are captured by the gateway, capped at 12 KB
--network room-internal    # no egress, no docker.sock, no provider credentials
timeout --kill-after=2s 300s   # hard wall clock per match
```

Two guards worth copying verbatim:

- **Credential whitelist at spawn.** `VultreAgentRuntime` builds the child environment from
  an allow-list (`PATH`, `HOME`, `DOCKER_*`); the inference key never enters the container.
  Our runtime does the same: a game container receives `PORT` and nothing else.
- **`containment_check` self-proof.** A small script inside the image asserts non-root,
  read-only root, loopback-only networking and no secret in `process.env`, and runs as a
  test. "The sandbox is fine" becomes a green check instead of a belief.

## 6. Room, match, attempt

The old backend conflated these: `Game` was both the room and the match, and `User.Sets`
was one player's guess history with no upper bound. Fixed vocabulary:

| Term | Meaning | Lifetime |
| --- | --- | --- |
| **Room** | `5`-char code, one game id, the player list | until idle for `ROOM_TTL` |
| **Match** | *一局* — one secret, one race to finish | one round of play |
| **Attempt** | *一次猜* — the old `Sets` entry | one move |
| **Phase** | `waiting → playing → finished` | inside a match |

A match is only a match if it is **bounded**. All three exits are mandatory and configurable
per game via `manifest.limits`:

1. a player reaches a winning state (Mastermind: 4 exact hits) → winner recorded,
2. every player spent `maxAttempts` (default `10`) → finished with **no winner**, secret revealed,
3. `matchSeconds` (default `300`) elapsed → same as 2.

After `finished`, a `rematchSeconds` (default `5`) countdown starts a fresh match
automatically: new secret, `attempts` cleared, `wins` kept. That is what makes a room
"playable for as long as people are around" instead of needing a manual `Reset` like the
old `GET /Game/Reset`.

Race mode (milestone 1) means every player guesses the *same* secret independently and the
first to finish wins. The `Room` model keeps `mode` so turn-based play can be added later
without touching the transport or presence layers.

## 7. Presence, leaving, disconnecting

Identity is a server-issued `playerId` + `token`, not a display name. The old backend
authenticated with the name string alone, so anyone could post guesses as someone else.

| Event | Behaviour |
| --- | --- |
| open `/r/<code>` | join; if a valid `playerId`+`token` is present, resume that player |
| duplicate names | suffixed (`joe` → `joe1`), the assigned name is returned to the client |
| socket closes | `presence = "disconnected"` — **not** removed; attempts and wins are kept |
| reconnect within `GRACE_SECONDS` (30) | same player, full snapshot including history |
| grace expires | `presence = "left"`; removed from the player list, score stays in room history |
| explicit leave | `left` immediately |
| host disconnects past grace | host passes to the earliest-joined online player |
| nobody online | `idleSince` set; `ROOM_TTL` (30 min) later the room is dropped |
| same token, second tab | the newer socket wins, the older gets `{ t: "error", code: "superseded" }` |

Guests are allowed: an anonymous visitor gets a token too, so "instant room link to invite
friends" does not require an account. Accounts add persistence and achievements later.

**Clock injection is the key testability decision.** `tick(room, now)` is a pure function;
heartbeat timeouts, grace expiry, match deadlines and room TTL are all derived from its
`now` argument. Tests assert `tick(room, t0 + 31_000)` — no `setTimeout`, no flaky waits,
the whole presence matrix runs in milliseconds.

## 8. Wire protocol

Server-authoritative, client is a reducer. JSON frames over one WebSocket, `version` bumps
on every state change so a late frame can be dropped.

```js
// client -> server
{ t: "join",  name }             // new player; the reply carries the token
{ t: "hello", playerId, token }  // resume after a reload or a dropped socket
{ t: "guess", move }             // shape defined by the game's manifest
{ t: "leave" }
{ t: "settings", config }        // host only, between matches: the game's normaliseConfig decides
{ t: "rematch" }                 // host only, once a match is over: deals the next one at once
{ t: "ping",  seq }

// server -> client
{ t: "ready",   roomCode, connectionId }        // socket accepted, join or hello next
{ t: "welcome", player: { id, name, token? }, snapshot }
{ t: "state",   version, snapshot, events? }    // one per change, same version for everyone
{ t: "error",   code, message }                 // bad_frame | bad_name | bad_token | room_full
                                                // not_joined | superseded | rate_limited | ...
{ t: "left" }                                   // your own leave was accepted
```

`snapshot` is `room.snapshot()`: room metadata (including `config`, the host's settings), the
player list, `you`, and `match` (`engine.view()`, which is where the secret is redacted). Clients are
reducers over `version`; `events` is a hint for
animations and logs, never a source of truth.

Nothing in the protocol is Mastermind-specific: `move` is opaque to the transport and
validated by `engine.applyMove`. That is what lets a new game appear without touching
`game/server.js`.

## 9. Storage split

| Data | Where | Why |
| --- | --- | --- |
| users, sessions | D1 via Better Auth (existing) | already there, Cookie-based |
| game catalogue, game versions | `games/` directory (+ checksum in DB when user games land) | deploy-time, immutable |
| room + match state | runtime memory | too hot for a round trip per move |
| room snapshots | SQLite on the `fyelan-data` volume, written when the room version moves (checked every tick) | survives a restart or a redeploy |
| finished-match history | same database: `matches` + `match_players` | replayed matches, room boards, "who did I play with" |

A crash now costs at most the changes of the last second, and a restart costs nothing: rooms are
loaded back from the snapshot at boot (`game/store.js`). The room object stays JSON-serialisable
(D1/D12), so a snapshot is `JSON.stringify(room)` and a restore is a parse — no ORM, no mapping.
`recordMatch` is idempotent, so a replayed event or a restored snapshot can never double-count a
win. Rooms are still not critical data; accounts are, and they stay in D1.

## 10. Security checklist

| Risk | Guard |
| --- | --- |
| secret leaked to clients | only `engine.view()` output crosses the wire; a test asserts the secret is absent from every frame |
| impersonation | server-issued `playerId`+`token`; a move is attributed by socket, never by a name in the payload |
| move flooding | per-socket rate limit (5 moves/s), same `deque` window idea as the Vultre demo |
| oversized frames | max 2 KB per client frame, connection closed on violation |
| room-code guessing | 5 chars from a 32-char alphabet excluding `0/O/1/l/I` ≈ 33M combos + join rate limit |
| leaderboard enumeration | the room code is the capability, exactly like the socket; read-only, ≤ 50 rows, no tokens |
| room flooding (`POST /rooms`) | hard ceiling (`MAX_ROOMS`, default 200 → `503`) plus a per-address sliding window (5 rooms / 10 min → `429` with `retry-after`) |
| limiter memory | at most 10k address buckets, expired stamps pruned on every check; `X-Forwarded-For` only read behind `TRUST_PROXY=1` |
| XSS through names | names validated to 1–10 chars, escaped on render (site already uses `textContent` for i18n) |
| SSRF / RCE from game definitions | tiering in §5; never fetch a game from a user-supplied URL at request time |
| credential leakage into containers | spawn-time allow-list, `containment_check` in CI |
| cross-origin abuse | `Origin` allow-list checked on the WebSocket upgrade, mirroring `check_origin` in `web/app.py` |

## 11. Test matrix

Every layer is testable without a network, a container or a real clock until L4:

| Level | File | Asserts |
| --- | --- | --- |
| L1 rules | `tests/game-rules.test.js` | scoring incl. **repeated colours** (`secret [1,1,2,3]` vs `[1,2,1,1]` → 1 exact, 2 misplaced — the classic bug the old C# `CheckEntrySet` got right), slot count, colour range |
| L2 match | `tests/game-match.test.js` | `waiting→playing→finished`; win on 4 exact; `maxAttempts` exhaustion reveals the secret and names no winner; `matchSeconds` deadline; `view()` never contains the secret |
| L3 presence | `tests/game-presence.test.js` | disconnect keeps attempts; reconnect inside grace restores them; past grace → `left`; host hand-off; all-offline → idle → `ROOM_TTL` drop; second tab supersedes the first — all via `tick(room, now + Δ)` |
| L4 transport | `tests/game-server.test.js` | real server on port 0, two sockets: broadcast consistency, reconnect snapshot, foreign-token move rejected, frame-size and rate limits |
| L5 containment | `tests/containment.test.js` | non-root, read-only root, no `docker.sock`, no secret in env, single listening port |
| L6 e2e | `scripts/smoke-docker.js` | `docker build` → `docker run` → `/healthz` → two fake clients finish a match |
| config guards | `tests/workflow.test.js` | the workflow file is valid YAML (P17), `/r/*` is routed through the Worker (P2), private dirs stay out of the assets |
| worker routing | `scripts/smoke-worker.js` | boots `wrangler dev`: `/r/AB12C` serves the room page, `/api/play/config` answers, `/privacy` still works |
| page helpers | `tests/room-page.test.js` | room-code parsing, per-room identity, the frame reducer, board projection, `parseBoard`/`formatRate`, result wording — all without a DOM |
| board route | `tests/game-server.test.js` + `tests/persistence.test.js` | shape and `404` without a database; a real win reaches the board; `?minMatches=2` and the 50-row cap over HTTP |
| page ⇄ server | `tests/game-server.test.js` | one test folds the server's real frames through the page's reducer |

`npm test` runs `node --test tests/*.test.js`, so every level up to L4 lives in one command with
no extra script and no browser: keep new test files flat in `tests/` (P4). L5/L6 join CI in step 5a.

The room page's palette comes from `GET /catalogue` on the runtime, not from a copy of `ui.json`,
because `/games/` is excluded from the served assets — one source of truth per game.

## 12. Roadmap

Each step ends with a reviewable diff and a command that proves it works.

| Step | Deliverable | Proof | Status |
| --- | --- | --- | --- |
| 0 | this document + branch | `git diff --stat` | **done** |
| 1 | `games/mastermind/` + `game/registry.js` + `game/rng.js` + L1/L2/registry tests + `scripts/play.js` CLI + `.github/workflows/tests.yml` | `npm test` (43 tests) · `npm run play -- --demo` | **done** |
| 2 | `game/room.js` + `game/presence.js` + L3 tests (pure, clock-injected) | `npm test` (67 tests) | **done** |
| 3 | `game/server.js`: `node:http` + `ws`, `/healthz`, `/rooms`, `/r/:code` upgrade, L4 tests | `npm run game` + two browsers | **done** |
| 4 | `r/index.html` room client (vanilla, like the rest of the site) + `/api/play/config` + `run_worker_first: ["/api/*", "/r/*"]` | `npm run smoke:worker` · two tabs play a full match | **done** |
| 5a | `docker/Dockerfile` + `compose.yaml` + `.github/workflows/image.yml` → GHCR; L5 containment + L6 smoke run in CI | green CI run, image tag in GHCR | **done** |
| 5b | evroc: boot disk + VM + security group, `docker compose pull && up`, point `playUrl` at it | `https://play.fyelan.com/healthz` · `docs/deploy-evroc.md` | **done** |
| 6a | persistence: `node:sqlite` store, room snapshots, match history, room board query | a restart keeps a room with players (tests + live VM) | **done** |
| M1-3 | the room board end to end: `GET /rooms/<code>/board` (wins / played / win rate, `?minMatches=`, 50-row cap) and the third card on the room page | `curl https://play.fyelan.com/rooms/<code>/board` · `npm test` (234) | **done** |
| M1-4 | abuse guards: `MAX_ROOMS` (`503 room_capacity`, `/healthz` reports `maxRooms`) and a per-address creation window (5 rooms / 10 min → `429` with `retry-after`); `X-Forwarded-For` is only read behind `TRUST_PROXY=1` | `npm test` (568, incl. `tests/room-guards.test.js` + four HTTP guard cases) · after the image deploy: `/healthz` reports `maxRooms`, a flood is refused | **ready (tests green; image deploy pending)** |
| M1-5 | identity: the runtime forwards only the socket's `Cookie`/`Authorization` to `SESSION_VERIFY_URL` (`GET /api/session` returns `{ user: { id, name } }` or 401); the player carries `userId`, a resume fills it, and `recordMatch` writes `match_players.user_id`; a guest or a verify failure stays a guest; production uses a `.fyelan.com` cookie so `play.fyelan.com` receives it | `npm test` (579, incl. `session-verify.test.js` · `session-endpoint.test.js` + the server identity cases) · local e2e: cookie → verify → the stored room snapshot has the account id | **ready (tests green; image deploy pending)** |


| 6b | catalogue: games from DB/git with checksums, tier-2 declarative games, tier-3 sandbox for authored engines | a second game loads without a code change | **ready (catalogue generated + wired, tests green)**: `scripts/games/catalog-build.js` builds the catalogue from each `scripts/games/<id>/` engine's `manifest` (no drift, checksum per engine, derived `href`/`i18n`); `scripts/build-catalogue.js` generates `catalog.generated.js` and `play/index.html` loads it (the hand-authored `catalog.js` is the fallback), guarded by a no-drift test. Adding a browser game = drop a package + re-run the build — no catalogue edit; a room game (mastermind) is a seed. `catalog.generated.js` is a *build*, not a hand edit: `npm run build:catalogue` regenerates it and a no-drift test + a CI step (`git diff --exit-code`) keep it immutable (6b / 3-min). DB-backed (user games) + tier-2 declarative + tier-3 sandbox remain |
| 7a | PromptPlay Phase A — design: the `spec` contract, 16 deterministic field validators (empty / yellow / red / green), the spark loop (`GREET`…`EXIT`) and the `/play` login-gated entry | `npm test` (234, incl. `promptplay-*.test.js`) · the roadmap renders, the loop is exercised | **ready (tests green)** |
| 7-prep | PromptPlay Phase 2-prep — the model gateway (`promptplay/llm.js`): a swappable provider (stub + http interface), `resolve` fallback chain, `withFallback` | `npm test` (incl. `promptplay-llm.test.js`) · the design page runs on the stub with no key | **done** |
| 7 | PromptPlay Phase B — generation: prompt → live model → game package → tier 3. **2b is done**: the live provider is `POST /api/design/llm` (`src/design-llm.js`), the evroc OpenAI-compatible call with the key held server-side; the design page consumes the gateway and degrades to the stub on any failure. **7-gen is done**: the generation baseline (`promptplay/generate.js`, D25) turns a confirmed all-green spec into a `browser-1` game package (`manifest` + a pure, bounded, seeded engine + `ui`), with the package's validity decided by `validatePackage` (not self-reported) and a not-complete design refused (the confirm gate, mirrored). The page's `confirmed` hand-off calls `POST /api/design/generate` (`src/design-generate.js`, login-gated, 503 degrade → the client falls back to the local generator); the endpoint returns the package's *data* (manifest + ui) — the engine is code and is never transmitted (the client rebuilds it locally or runs it in a container later). The live provider specializes the engine later. **The (a) hand-off is wired**: the design page's `confirmed` step *mounts* the deterministic baseline (`engine.mount` into a live play area), so a confirmed design is played in the browser, not just announced; the generation-to-tier-3 flow (running it — ②, needs the 6b catalogue/sandbox) is not started; **D51** adds the compiled path: the model writes the engine body, the VM sandbox validates contract + canonical replay, and the page runs the stored source in an opaque-origin iframe (no template dispatch/fallback) | `npm test` (268, incl. `promptplay-generate.test.js` + `design-generate.test.js` + `promptplay-llm.test.js` + `design-llm.test.js`) | **ready (tests green)** |
| 7c | PromptPlay content guardrail — a deterministic gate (`promptplay/safety.js`) keeps sex / religion / violence / hate / profanity / gambling / self-harm / PII / brand out of the spec; a blocked value never enters the spec and the loop returns a soft `reframe` (the word hook words a gentle, in-language redirect). The gate is deterministic (not the model's call), so it covers the stub and the live provider alike | `npm test` (250, incl. `promptplay-safety.test.js` + the `promptplay-loop.test.js` reframe cases) · a false positive costs at most a turn, never a broken design (D24) | **ready (tests green)** |
| 7-conv | PromptPlay conversation upgrade — one `turn` (field updates + a spoken reply in the user's language), so a rich message fills several fields at once and "do you know 华容道 / Klotski?" gets a real answer; the live provider is chosen by a `GET /api/design/llm` availability probe (never a key in the browser); a failed live call degrades to the deterministic provider, which now recognises classic games (`promptplay/knowledge.js`) and speaks en/sv/no/zh-CN (`promptplay/phrases.js`); the page re-words its local lines on a language switch and is covered end to end by a fake-DOM page test (D26–D27) | `npm test` (337, incl. `promptplay-design-page.test.js`, `promptplay-knowledge.test.js`, `promptplay-phrases.test.js`) · a Chinese message answers in Chinese, fills the checklist in one turn, and a confirmed design still mounts the playable baseline | **ready (tests green)** |
| 7-play | PromptPlay generated games are **playable**: `rules.mechanicKind` selects a real engine — Klotski (华容道: a 4×5 slide puzzle, the 2×2 block must reach the exit) or falling blocks (俄罗斯方块: 10×20, rotate/move/drop, row clears) — with the generic tap baseline only for a mechanic that has no engine yet; `manifest.mechanic` tells the page, which says "playable now" and mounts the grid board. A **knowledge question is answered before anything is acted on**: "do you know Klotski?" gets an answer plus "shall I design it?", and no field is filled until the user says yes (`session.pendingGame`) | `npm test` (337, incl. `promptplay-engines.test.js`) · design a 华容道, click a block and slide the king to the exit; design a 俄罗斯方块, the piece falls, rotates and a full row clears (D28) | **ready (tests green)** |
| 7-edit | A generated game can be **fixed and regenerated**: “Edit the design” stops the mounted engine (`stop()`), removes the board and returns the loop to editing; every checklist row is clickable and edits inline (a composite field takes keyed JSON); confirm then regenerates and remounts a fresh board (D30) | `npm test` (337, incl. `promptplay-design-page.test.js`) · generate 华容道, edit the name inline, confirm → the new board mounts and the old loop/listener is stopped | **ready (tests green)** |
| 7-guide | The **live** design conversation is handed the curated catalogue and a one-question policy: answer first → offer 2–3 concrete directions → fill every field the message supports in one pass → name the single next step. The model may recommend only the known games (with their Chinese aliases), and the question gate still keeps a question from writing a field (D31) | `npm test` (322) · with a key: “你知道什么游戏” → a catalogue answer with one guiding question, checklist unchanged; “做一个华容道” → multiple fields filled and the next step named | **ready (tests green)** |
| 7-live | Live reliability: the reasoning model's thinking is disabled by default (so `content` is not null), one retry if the token budget is exhausted, loose values normalised (`game.type`/`board`/`input`), a known game fills the preset, and a mode badge shows online/local with the reason (D32–D33) | `npm test` (331) · with the key: “你知道什么游戏” → 200 + a catalogue answer; “做一个华容道” → 16/16 fields and the right engine | **ready (tests green)** |
| 7-input | Klotski input is unambiguous (a click only when one legal step, drag for direction, click an empty cell to pull its only mover); a double confirm generates once; a live reply is not followed by a second deterministic nudge; the word hook is localized; a bug report is answered honestly (engine code is not editable) (D34) | `npm test` (337) · generate 华容道: drag a block into a newly opened gap; double-click confirm → one game | **ready (tests green)** |
| 7-studio | The private **Game Studio** at `/account/studio`: a project list on the left (many projects per user), the conversation in the middle, and a Preview / Design / Code canvas on the right. A build opens in Preview; *Edit design* returns to Design; reopening a project restores its newest build; `/promptplay` redirects here (D54) | `npm test` (511, incl. `design-projects.test.js`) · sign in → profile → Studio: two projects, build one and play it on the right, switch projects and come back to the same build | **ready (tests green)** |
| M0 | admin foundation: the operational event log (sign-up, sign-in, API 5xx, admin action; 90-day retention with a daily cron) and the `better-auth` admin columns (`role`, `banned`, `banReason`, `banExpires`, `session.impersonatedBy`) — the prerequisite for game publishing and the admin page | `npm test` (522, incl. `tests/events.test.js`) · `npm run db:migrate:local` applies `0010` | **ready (tests green)** |
| A-server | game listings: a mutable listing over an immutable build — `/api/games` (publish or park, public list, owner list, one listing, source, PATCH, DELETE). A public row requires a tested artifact; the slug stays stable across renames; a banned author disappears from the public list; the content gate covers title and summary | `npm test` (535, incl. `tests/game-listings.test.js`) · live with `wrangler dev`: guest list/one/source `200`, PATCH to private → `404` | **ready (tests green)** |
| A-UI | the publish panel (name, one-line, public/private), the profile's "Your games" (Draft / Private / Public badges, toggle, unpublish), `g/index.html` serving `/g/` and `/g/<slug>` from the shared sandbox (`scripts/game-frame.js`), and the `/play` community section | `npm test` (546, incl. `game-page.test.js` · `game-frame.test.js`) · `wrangler dev`: `/g/` and `/g/<slug>` return the page, `/play` and `/account` carry the new sections | **ready (tests green)** |
| B | the admin API + page: `/api/admin/overview` (users, sessions, logins, games, errors, runtime probe), a user list with counts, ban/unban, a one-time temporary password, delete, and the event log; access is `role = 'admin'` or `ADMIN_EMAILS`, and every action writes an audit event | `npm test` (560, incl. `admin.test.js` · `admin-page.test.js`) · live `wrangler dev`: overview 200, ban/unban/reset/delete, guest 401 | **ready (tests green)** |
| Studio decisions | pending decisions as a clickable chat card: tick a row to accept it, "Let Spark decide" names the suggestion Spark will use, edit/answer links, one card refreshed in place and removed when nothing is pending; the composer auto-grow no longer shrinks or jitters (D56) | `npm test` (634) · Studio chat: Confirm on a preset → card with checkboxes; tick one row → only that field is confirmed; brief assumptions and review repairs apply from the card | **ready (tests green)** |
| Build trace & history | every build keeps its prompt, the model's thinking and the restatement (`builds.prompt_system/prompt_user/trace`, migration 0013); the compiler keeps the newest conversation lines, flushes the save first, and a refinement carries the earlier asks + the spec diff; `/api/builds/<id>/trace` and `?designId=&all=1`; the Code tab shows "How this build was made" and the project's build history (D57) | `npm test` (642) · build a game → Code tab shows the prompt/thinking toggles and the history; click Trace on an older build → its prompt and thinking load | **ready (tests green)** |
| Thinking & stage stream | an animated thinking bubble (rotating mark + label) for every wait; `/api/design/compile` streams NDJSON stage events (`stream: true`, JSON path unchanged); code generation thinks by default and its reasoning is kept; non-blocking restatement `uncertainties` (D58) | `npm test` (646) · build a game → the bubble walks restating → writing → validating → done; the Code tab shows the thinking; a long reply shows the spinner until it lands | **ready (tests green)** |
| Codegen quality | `engine-contract-4`: static-DOM reference, `place/erase/withDifficulty` for cell games in the contract + canonical replay, per-mechanic build notes, and a mount smoke in the sandbox (rejects per-frame DOM rebuilds, a missing handle, a `stop()` that does not stop); the code agent loops plan → write → validate → self-review → repair (`EVROC_CODEGEN_LOOP=off` restores one-shot) (D59/D60) | `npm test` (658) · `tests/sandbox.test.js` rejects a rebuilding engine; `tests/design-compile.test.js` repairs a failing review; `npm run inspect:builds -- --latest grid-deduction` dumps prompt/trace/analysis | **ready (tests green)** |
| Codegen quality II/III | `engine-contract-5`: token budgets, truncation retry and named failure codes (`promptplay/errcodes.js`, `compile_failures`) (D61); one host contract, the pre-tested ui kit as `mount`'s 4th argument, a DOM-faithful mount smoke and deterministic convention checks in the sandbox (D62); the sandbox clicks the game (`uichecks.interact`, rendered-board + score checks for sliding/falling blocks) and `npm run ab:codegen` (D63); the frame owns the play chrome (`#pp-shell`, `#pp-top`, `#pp-difficulty`, `#pp-hud`, `#pp-footer`, `#pp-status`, `#pp-controls`, `#pp-overlay`, `--pp-*` tokens) and the kit gains a shell adapter (uikit 2.0.0) (D64) | `npm test` · `tests/promptplay-mountsmoke.test.js`, `tests/sandbox.test.js`, `tests/promptplay-shell.test.js`, `tests/game-frame.test.js`, `tests/promptplay-recipes.test.js`; `npm run ab:codegen` runs the loop-on/off A/B | **ready (tests green)** |
| Codegen quality IV | `engine-contract-6`: the engine binds the frame's chrome with `ui.shell({ doc, labels, onRestart })` and puts only its board in `#game-surface` — a hand-built top bar, difficulty selector, HUD, footer, restart button or result card is a review finding, and a difficulty control outside `#pp-difficulty` fails the sandbox with `ui_shell_missing`; `restart()` must reset to a fresh running game, close the card and re-arm the frame loop — the mount smoke now runs a real match out on one clock at 50 ms a frame (a 15-minute match is still run out: 20 000-frame cap) before calling `restart()` and reports `restart_not_resetting` / `loop_not_rearmed` (D66); the reference engines, the three recipes and the recorded Snake fixture are rewritten on the shell | `npm test` (731, incl. `promptplay-mountsmoke.test.js`, `promptplay-shell.test.js`, `promptplay-recipes.test.js`, `promptplay-compiled-snake.test.js`, `sandbox.test.js` — the three codes come back from a real sandbox child) · a compiled engine with two top bars or a dead restart no longer validates | **ready (tests green)** |

| Gomoku room game — 28 masked board shapes (up to 23×23, a hole is `-1` so no line crosses it), 2–4 seated colours (black / white / red / blue), host-only settings between matches (`{ t: "settings", config }`, refused while a match runs) and an immediate rematch (`{ t: "rematch" }`); `/catalogue` exposes `options` (null for games with nothing to pick) | `npm test` (726, incl. `game-gomoku-shapes.test.js`, `game-presence.test.js`, `game-server.test.js`, `room-page.test.js`) · `npm run game`: a 4-player diamond-19 room, the host switches to `win: 4` between matches and starts the next one at once (D65) | **ready (tests green)** |












Steps 1–3 are pure Node with zero infrastructure, which is why they come first: the rules and
the disconnect semantics get nailed down by fast tests before any socket or container is in
the loop.

## 13. Open questions

1. **evroc surface** — VM with Docker, or their Kubernetes/managed container product? Affects
   step 5 only; `compose.yaml` is written so both are reachable without code changes.
2. **Runtime database** — start on SQLite volume, or Postgres from day one on evroc?
   Suggestion: SQLite for step 3–5, switch behind `store.js` when history matters.
3. **Rematch trigger** — automatic countdown (current design) vs host-only `rematch`?
   Automatic is friendlier for "instant room link"; host control avoids surprise starts.
4. **Account requirement** — guests allowed (current design). Should a *game author* need an
   account? Suggestion: yes, from step 6.

## 14. Local environment constraints

The development machine is the limit here, so it is written down rather than rediscovered:
**iMac13,2** — a 2012 27" iMac with a quad-core **i7-3770 (Ivy Bridge, no AVX2)**, 16 GB RAM,
~43 GB free, running **macOS 15.3.2** where that model officially stops at Catalina, i.e. an
OpenCore Legacy Patcher install. `kern.hv_support = 1`, so virtualisation exists in principle.

What that rules out:

| Tool | Status | Why |
| --- | --- | --- |
| Homebrew | **not installed, installer refuses** | do not make anything depend on it |
| OrbStack | **impossible** | Apple Silicon only |
| Docker Desktop | **unreliable** | current releases assume supported hardware; OCLP + pre-Haswell CPU |
| Local `docker build` / `compose` | **not available** | — |

So the rule for this repo: **the local loop is Node only.** No step may require a container,
a package manager or Apple Silicon on the development machine.

| Need | Where it happens instead |
| --- | --- |
| image build | GitHub Actions (`ubuntu-latest` already has Docker) → push to GHCR |
| L5 containment test, L6 smoke test | the same CI job |
| running the runtime | `npm run game` locally; the container only on the evroc VM |
| evroc CLI | `curl -fsSL https://docs.evroc.com/install.sh \| bash` — the script maps `x86_64 → darwin_amd64` and drops the binary in `/usr/local/bin`; no brew involved |
| GitHub auth | `gh auth login` (`gh 2.106.1` is already installed) |

Verified working on this machine: `node v26.14.0`, `git 2.39.5`, `curl 8.7.1`,
`python3 3.9.6`, `gh 2.106.1`, Xcode command line tools. `npm test` runs green.

That constraint is a feature for portability: because the image is built in CI and the
container only ever runs on the server, the runtime is forced to stay a plain, self-contained
Node program — exactly the property §3 asks for.
