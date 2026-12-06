#!/usr/bin/env node
/**
 * L6: does the built image actually play?
 *
 *   node scripts/smoke-container.js http://127.0.0.1:8080
 *
 * Speaks to the running container over plain HTTP and the standard `WebSocket` that ships with
 * Node, so it proves a browser-shaped client works — not just our own `ws`-based tests.
 * Two players join, one guesses, and both must see the same board.
 */
const base = (process.argv[2] || process.env.SMOKE_BASE || "http://127.0.0.1:8080").replace(/\/$/, "");
const wsBase = base.replace(/^http/, "ws");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, label, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function player(code, name) {
  const socket = new WebSocket(`${wsBase}/r/${code}`);
  const frames = [];
  socket.addEventListener("message", (event) => {
    frames.push(JSON.parse(event.data));
  });

  const state = () => {
    for (let index = frames.length - 1; index >= 0; index -= 1) {
      if (frames[index].t === "state") return frames[index];
    }
    return null;
  };

  return {
    socket,
    name,
    frames,
    state,
    ready: () => frames.some((frame) => frame.t === "ready"),
    welcomed: () => frames.some((frame) => frame.t === "welcome"),
    error: () => frames.find((frame) => frame.t === "error") || null,
    send: (message) => socket.send(JSON.stringify(message)),
  };
}

/**
 * A two-player Gomoku round, started exactly the way the `/gomoku` page's "Play with a friend"
 * button does it: `POST /rooms {gameId:"gomoku"}`, two sockets join, black drops a stone.
 *
 * This is the guard that was missing when the live `/gomoku` invite shipped broken: the deployed
 * runtime image had no `games/gomoku`, so the request answered `400 unknown_game` while the site
 * showed "Could not create a room". The old smoke only ever proved Mastermind, so nobody noticed
 * until a user tried to invite a friend. Building, playing and asserting a Gomoku room here means
 * an image that cannot host Gomoku now fails CI instead of reaching `play.fyelan.com`.
 */
async function gomokuRound() {
  const created = await fetch(`${base}/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ gameId: "gomoku" }),
  });
  if (created.status !== 201) {
    throw new Error(`POST /rooms {gameId:"gomoku"} returned ${created.status} — the runtime cannot host Gomoku`);
  }
  const { code } = await created.json();
  console.log(`POST /rooms gomoku   ${created.status} ${code}`);

  const black = player(code, "black");
  const white = player(code, "white");

  await waitFor(() => black.ready() && white.ready(), "both gomoku sockets to be ready");
  black.send({ t: "join", name: "black" });
  white.send({ t: "join", name: "white" });

  await waitFor(() => black.welcomed() && white.welcomed(), "both gomoku players to be welcomed");
  const failure = black.error() || white.error();
  if (failure) throw new Error(`gomoku join failed: ${failure.code} ${failure.message}`);

  // The 1 s scheduler starts the match once both players are online.
  await waitFor(
    () => black.state() && black.state().snapshot.phase === "playing",
    "the gomoku match to start",
  );

  const match = black.state().snapshot.match;
  const size = (match && match.size) || 15;
  const centre = Math.floor(size / 2) * size + Math.floor(size / 2);
  // Black joined first, so black owns the black stones and moves first.
  black.send({ t: "guess", move: centre });

  await waitFor(() => {
    const view = white.state() && white.state().snapshot.match;
    return Boolean(view && view.board && view.board[centre] !== 0);
  }, "the white player to see black's stone");

  black.socket.close();
  white.socket.close();
  console.log(`gomoku round         black placed at ${centre}`);
}

async function main() {
  const health = await fetch(`${base}/healthz`);
  if (!health.ok) throw new Error(`/healthz returned ${health.status}`);
  console.log(`healthz              ${health.status} ${await health.text()}`);

  const catalogue = await fetch(`${base}/catalogue`);
  const { games } = await catalogue.json();
  console.log(
    `GET /catalogue       ${catalogue.status} ${games.length} game(s): ${games.map((entry) => entry.id).join(", ")}`,
  );

  // Every game the pages link to has to be in the runtime. A runtime image built before a game
  // was added keeps answering that game with `unknown_game`; requiring it here fails the build.
  const game = games.find((entry) => entry.id === "mastermind");
  if (!game) throw new Error("the catalogue is missing mastermind");
  if (!games.some((entry) => entry.id === "gomoku")) {
    throw new Error("the catalogue is missing gomoku — is this a stale runtime image?");
  }
  const palette = (game.ui && game.ui.palette) || [];
  if (palette.length === 0) throw new Error("the catalogue has no palette");

  const created = await fetch(`${base}/rooms`, { method: "POST", body: "{}" });
  if (created.status !== 201) throw new Error(`POST /rooms returned ${created.status}`);
  const { code } = await created.json();
  console.log(`POST /rooms          ${created.status} ${code}`);

  const ann = player(code, "ann");
  const bob = player(code, "bob");

  await waitFor(() => ann.ready() && bob.ready(), "both sockets to be ready");
  ann.send({ t: "join", name: "ann" });
  bob.send({ t: "join", name: "bob" });

  await waitFor(() => ann.welcomed() && bob.welcomed(), "both players to be welcomed");
  const failure = ann.error() || bob.error();
  if (failure) throw new Error(`join failed: ${failure.code} ${failure.message}`);

  await waitFor(
    () => ann.state() && ann.state().snapshot.phase === "playing",
    "the first match to start",
  );
  await waitFor(
    () => bob.state() && bob.state().snapshot.players.length === 2,
    "bob to see two players",
  );
  console.log(`match started        ${ann.state().snapshot.matchIndex} (version ${ann.state().version})`);

  ann.send({ t: "guess", move: palette.map((_, index) => index % palette.length).slice(0, game.config.slots) });

  await waitFor(() => {
    const state = bob.state();
    if (!state || !state.snapshot.match) return false;
    const board = state.snapshot.match.players.find((entry) => entry.id === ann.state().snapshot.you.id);
    return Boolean(board && board.attempts.length === 1);
  }, "bob to see ann's guess");

  const board = bob
    .state()
    .snapshot.match.players.find((entry) => entry.id === ann.state().snapshot.you.id);
  console.log(`guess broadcast      ${board.attempts.length} attempt(s), ${board.attemptsLeft} left`);

  if (ann.state().snapshot.match.secret !== null) {
    throw new Error("the secret leaked into a frame while the match was running");
  }

  ann.socket.close();
  bob.socket.close();

  // Prove the second published game actually plays, not just that it is listed.
  await gomokuRound();
  console.log("ok");
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
