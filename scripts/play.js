#!/usr/bin/env node
/**
 * Play Mastermind in a terminal — the first proof that the rules work without a socket.
 *
 *   npm run play                 # interactive: type four numbers per guess
 *   npm run play -- --demo       # scripted match, exits 0 (used by CI)
 *   npm run play -- --seed 42    # reproducible hidden code
 *
 * This file owns the clock (`Date.now()`) on purpose: decision D6 only forbids time and
 * randomness inside the rules and the room, and someone has to supply them.
 */
const { createInterface } = require("node:readline/promises");
const { stdin, stdout } = require("node:process");

const { loadGame } = require("../game/registry.js");
const { createRng } = require("../game/rng.js");

const args = process.argv.slice(2);
const demo = args.includes("--demo");
const seedArg = args.indexOf("--seed");
const seed = seedArg === -1 ? 7 : Number(args[seedArg + 1]);

function line(exact, misplaced, slots) {
  return "●".repeat(exact) + "○".repeat(misplaced) + "·".repeat(Math.max(0, slots - exact - misplaced));
}

function printAttempt(number, attempt, slots) {
  const colours = attempt.colors.join(" ");
  const verdict = line(attempt.exact, attempt.misplaced, slots);
  console.log(
    `  ${String(number).padStart(2)}. ${colours}   ${verdict}   ${attempt.exact} exact, ${attempt.misplaced} misplaced`,
  );
}

function printResult(state, name) {
  if (state.winner) {
    const attempts = state.players[state.winner].attempts.length;
    console.log(`  finished: ${name} cracked the code in ${attempts} attempt(s) — ${state.secret.join(" ")}`);
    return;
  }
  if (state.finishReason === "deadline") {
    console.log(`  finished: out of time, the code was ${state.secret.join(" ")}`);
    return;
  }
  console.log(`  finished: out of attempts, the code was ${state.secret.join(" ")}`);
}

/** Random guesses until the match ends. Deterministic for a given seed. */
function demoMatch(game, { seed: demoSeed, playerId, named }) {
  const { manifest } = game;
  let rng;
  let state;
  if (named) {
    // Named run: a fixed code and two guesses that end in a win, so the success path is shown.
    state = game.engine.createState({
      manifest,
      playerIds: [playerId],
      rng: createRng(demoSeed),
      now: Date.now(),
      secret: [1, 2, 3, 0],
    });
    const guesses = [
      [1, 2, 0, 3],
      [1, 2, 3, 0],
    ];
    let clock = Date.now();
    for (const guess of guesses) {
      clock += 1000;
      const result = game.engine.applyMove(state, { playerId, move: guess, now: clock });
      if (result.error) throw new Error(result.error.message);
      state = result.state;
      printAttempt(state.players[playerId].attempts.length, state.players[playerId].attempts.at(-1), state.slots);
    }
    printResult(state, playerId);
    return state;
  }

  rng = createRng(demoSeed);
  state = game.engine.createState({ manifest, playerIds: [playerId], rng, now: Date.now() });
  const guessRng = createRng(demoSeed + 1);
  let clock = Date.now();
  while (!game.engine.isFinished(state)) {
    clock += 1000;
    const move = Array.from({ length: state.slots }, () => Math.floor(guessRng() * state.colors));
    const result = game.engine.applyMove(state, { playerId, move, now: clock });
    if (result.error) throw new Error(result.error.message);
    state = result.state;
    printAttempt(state.players[playerId].attempts.length, state.players[playerId].attempts.at(-1), state.slots);
  }
  printResult(state, playerId);
  return state;
}

async function interactive(game, playerId) {
  const { manifest } = game;
  let state = game.engine.createState({
    manifest,
    playerIds: [playerId],
    rng: createRng(seed),
    now: Date.now(),
  });

  console.log(`${manifest.name} — ${state.slots} slots, ${state.colors} colours, seed ${seed}`);
  console.log(`type ${state.slots} numbers 0..${state.colors - 1}, for example: 0 1 2 3`);

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    while (!game.engine.isFinished(state)) {
      const answer = await rl.question(`guess (${state.players[playerId].attempts.length + 1}/${state.maxAttempts})> `);
      const move = answer
        .split(/[\s,]+/)
        .filter((token) => token.length > 0)
        .map(Number);
      const result = game.engine.applyMove(state, { playerId, move, now: Date.now() });
      if (result.error) {
        console.log(`  ${result.error.message}`);
        continue;
      }
      state = result.state;
      printAttempt(state.players[playerId].attempts.length, state.players[playerId].attempts.at(-1), state.slots);
    }
    printResult(state, playerId);
  } finally {
    rl.close();
  }
}

async function main() {
  const game = loadGame("mastermind");
  if (demo) {
    console.log(`${game.manifest.name} — 4 slots, 6 colours, ${game.manifest.limits.maxAttempts} attempts`);
    console.log("\nmatch 1: blind guesses (worst case)");
    demoMatch(game, { seed, playerId: "you", named: false });
    console.log("\nmatch 2: a win");
    demoMatch(game, { seed, playerId: "you", named: true });
    return;
  }
  await interactive(game, "you");
}

main().catch((error) => {
  console.error(`error: ${error.message}`);
  process.exit(1);
});
