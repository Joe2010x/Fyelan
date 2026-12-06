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

async function main() {
  const health = await fetch(`${base}/healthz`);
  if (!health.ok) throw new Error(`/healthz returned ${health.status}`);
  console.log(`healthz              ${health.status} ${await health.text()}`);

  const created = await fetch(`${base}/rooms`, { method: "POST", body: "{}" });
  if (created.status !== 201) throw new Error(`POST /rooms returned ${created.status}`);
  const { code } = await created.json();
  console.log(`POST /rooms          ${created.status} ${code}`);

  const catalogue = await fetch(`${base}/catalogue`);
  const { games } = await catalogue.json();
  // This smoke plays a Mastermind round (guesses / attempts), so pick that game by id: the catalogue
  // is ordered alphabetically and gomoku (which has no colour palette) now sorts first.
  const game = games.find((entry) => entry.id === "mastermind") || games[0];
  const palette = (game.ui && game.ui.palette) || [];
  console.log(`GET /catalogue       ${catalogue.status} ${games.length} game(s), ${palette.length} colours`);
  if (palette.length === 0) throw new Error("the catalogue has no palette");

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
  console.log("ok");
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
