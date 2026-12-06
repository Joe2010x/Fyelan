const test = require("node:test");
const assert = require("node:assert/strict");

const engine = require("../games/mastermind/engine.js");
const manifest = require("../games/mastermind/manifest.json");
const { createRng } = require("../game/rng.js");

const NOW = 1_700_000_000_000;
const SECRET = [1, 2, 3, 0];

function variant({ config = {}, limits = {} } = {}) {
  return {
    ...manifest,
    config: { ...manifest.config, ...config },
    limits: { ...manifest.limits, ...limits },
  };
}

function newState({ players = ["p1"], secret = SECRET, now = NOW, gameManifest = manifest } = {}) {
  return engine.createState({
    manifest: gameManifest,
    playerIds: players,
    rng: createRng(1),
    now,
    secret,
  });
}

function move(state, playerId, colors, now) {
  const result = engine.applyMove(state, { playerId, move: colors, now });
  assert.equal(result.error, undefined, `unexpected error: ${JSON.stringify(result.error)}`);
  return result;
}

test("solving the code ends the match and names the winner", () => {
  const { state, events } = move(newState(), "p1", SECRET, NOW + 1000);

  assert.equal(state.phase, "finished");
  assert.equal(state.winner, "p1");
  assert.equal(state.finishReason, "win");
  assert.equal(state.finishedAt, NOW + 1000);
  assert.equal(state.players.p1.solvedAt, NOW + 1000);
  assert.deepEqual(
    events.map((event) => event.type),
    ["attempt", "match_finished"],
  );
  assert.equal(events.at(-1).reason, "win");
});

test("every attempt increases the version so stale frames can be dropped", () => {
  let state = newState();
  assert.equal(state.version, 1);

  state = move(state, "p1", [0, 0, 0, 0], NOW + 1000).state;
  assert.equal(state.version, 2);

  state = move(state, "p1", [0, 0, 0, 1], NOW + 2000).state;
  assert.equal(state.version, 3);
  assert.equal(state.players.p1.attempts.length, 2);
});

test("running out of attempts ends the match without a winner", () => {
  let state = newState({ gameManifest: variant({ limits: { maxAttempts: 2 } }) });

  state = move(state, "p1", [5, 5, 5, 5], NOW + 1000).state;
  assert.equal(state.phase, "playing");

  const result = move(state, "p1", [5, 5, 5, 4], NOW + 2000);
  state = result.state;

  assert.equal(state.phase, "finished");
  assert.equal(state.winner, null);
  assert.equal(state.finishReason, "max_attempts");
  assert.equal(result.events.at(-1).type, "match_finished");
});

test("a finished match refuses further guesses", () => {
  const { state } = move(newState(), "p1", SECRET, NOW + 1000);
  const after = engine.applyMove(state, { playerId: "p1", move: [0, 0, 0, 0], now: NOW + 2000 });
  assert.equal(after.error.code, "match_finished");
});

test("a player who used every attempt cannot guess again", () => {
  const state = newState({
    players: ["p1", "p2"],
    gameManifest: variant({ limits: { maxAttempts: 1 } }),
  });
  const first = move(state, "p1", [5, 5, 5, 5], NOW + 1000).state;
  assert.equal(first.phase, "playing", "p2 still has an attempt left");

  const again = engine.applyMove(first, { playerId: "p1", move: [5, 5, 5, 4], now: NOW + 2000 });
  assert.equal(again.error.code, "out_of_attempts");
});

test("the match ends when every player is exhausted, not when one is", () => {
  const state = newState({
    players: ["p1", "p2"],
    gameManifest: variant({ limits: { maxAttempts: 1 } }),
  });
  const afterFirst = move(state, "p1", [5, 5, 5, 5], NOW + 1000).state;
  assert.equal(afterFirst.phase, "playing");

  const afterSecond = move(afterFirst, "p2", [5, 5, 5, 4], NOW + 2000).state;
  assert.equal(afterSecond.phase, "finished");
  assert.equal(afterSecond.finishReason, "max_attempts");
});

test("the deadline is enforced by tick, not by wall-clock reads inside the rules", () => {
  const state = newState();

  const early = engine.tick(state, NOW + 1000);
  assert.equal(early.state, state, "nothing changed before the deadline");
  assert.deepEqual(early.events, []);

  const late = engine.tick(state, state.deadlineAt);
  assert.equal(late.state.phase, "finished");
  assert.equal(late.state.finishReason, "deadline");
  assert.equal(late.state.winner, null);
  assert.equal(late.events[0].type, "match_finished");
});

test("a guess after the deadline is rejected", () => {
  const state = newState();
  const result = engine.applyMove(state, { playerId: "p1", move: [0, 0, 0, 0], now: state.deadlineAt });
  assert.equal(result.error.code, "match_deadline");
});

test("view() hides the code while the match runs and reveals it when it is over", () => {
  const playing = newState();
  const playingView = engine.view(playing, "p1");

  assert.equal(playingView.secret, null);
  assert.ok(!JSON.stringify(playingView).includes('"secret":[1,2,3,0]'));
  assert.equal(playingView.you.attemptsLeft, manifest.limits.maxAttempts);
  assert.equal(playingView.phase, "playing");

  const { state } = move(playing, "p1", SECRET, NOW + 1000);
  const finishedView = engine.view(state, "p1");

  assert.deepEqual(finishedView.secret, SECRET);
  assert.equal(finishedView.winner, "p1");
});

test("view() reports every player's board, which is what race mode shows", () => {
  let state = newState({ players: ["p1", "p2"] });
  state = move(state, "p1", [0, 1, 2, 3], NOW + 1000).state;

  const view = engine.view(state, "p2");
  const p1 = view.players.find((player) => player.id === "p1");
  const p2 = view.players.find((player) => player.id === "p2");

  assert.equal(p1.attempts.length, 1);
  assert.equal(p1.attemptsLeft, manifest.limits.maxAttempts - 1);
  assert.equal(p2.attempts.length, 0);
  assert.equal(view.you.id, "p2");
});

test("summary() carries the code and the attempts for history and replay", () => {
  const { state } = move(newState(), "p1", SECRET, NOW + 1000);
  const summary = engine.summary(state);

  assert.equal(summary.gameId, "mastermind");
  assert.equal(summary.winner, "p1");
  assert.deepEqual(summary.secret, SECRET);
  assert.equal(summary.players[0].attempts.length, 1);
  assert.deepEqual(summary.players[0].attempts[0], { colors: SECRET, exact: 4, misplaced: 0, at: NOW + 1000 });
});

test("a late arrival can be enlisted into a running match with a full budget", () => {
  const state = newState({ players: ["p1"] });
  assert.equal(state.version, 1);

  const { state: joined } = engine.enlist(state, "p2");

  assert.deepEqual(Object.keys(joined.players).sort(), ["p1", "p2"]);
  assert.equal(joined.players.p2.attempts.length, 0);
  assert.equal(joined.version, 2, "one bump, not two");
  assert.equal(state.players.p2, undefined, "the input is untouched");

  const again = engine.enlist(joined, "p2");
  assert.equal(again.state, joined, "enlisting twice is a no-op");
});

test("enlisting into a finished match is refused", () => {
  const { state } = move(newState(), "p1", SECRET, NOW + 1000);
  const result = engine.enlist(state, "late");
  assert.equal(result.state, state);
  assert.equal(result.state.players.late, undefined);
});

test("retiring a player drops them so the others can still finish", () => {
  const state = newState({ players: ["p1", "p2"], gameManifest: variant({ limits: { maxAttempts: 1 } }) });
  const afterP1 = move(state, "p1", [5, 5, 5, 5], NOW + 1000).state;

  const retired = engine.retire(afterP1, "p1", NOW + 2000);

  assert.deepEqual(Object.keys(retired.state.players), ["p2"]);
  assert.equal(retired.state.phase, "playing", "p2 still has an attempt");
  assert.deepEqual(retired.events, []);
});

test("retiring the last player abandons the match", () => {
  const state = newState({ players: ["p1"] });
  const result = engine.retire(state, "p1", NOW + 1000);

  assert.equal(result.state.phase, "finished");
  assert.equal(result.state.finishReason, "abandoned");
  assert.equal(result.state.winner, null);
  assert.equal(result.events[0].type, "match_finished");
});

test("retiring a player who was the last one with attempts left ends the match", () => {
  const state = newState({
    players: ["p1", "p2"],
    gameManifest: variant({ limits: { maxAttempts: 1 } }),
  });
  const afterP1 = move(state, "p1", [5, 5, 5, 5], NOW + 1000).state;
  const afterP2 = move(afterP1, "p2", [5, 5, 5, 4], NOW + 2000).state;
  assert.equal(afterP2.phase, "finished", "both were already spent");

  const result = engine.retire(afterP2, "p2", NOW + 3000);
  assert.equal(result.state, afterP2, "a finished match stays as it is");
});

test("solving does not end a round while another player can still beat your attempt count", () => {
  const result = move(newState({ players: ["p1", "p2"] }), "p1", SECRET, NOW + 1000);
  assert.equal(result.state.phase, "playing", "p2 can still do better");
  assert.equal(result.state.winner, null);
  assert.equal(result.state.players.p1.solvedAt, NOW + 1000);
  assert.deepEqual(result.events.map((event) => event.type), ["attempt"]);
});

test("the fewest attempts wins, not whoever solved first", () => {
  let state = newState({ players: ["p1", "p2"] });
  // p1 cracks the code on its 3rd attempt.
  state = move(state, "p1", [5, 5, 5, 5], NOW + 1).state;
  state = move(state, "p1", [5, 5, 5, 4], NOW + 2).state;
  state = move(state, "p1", SECRET, NOW + 3).state;
  assert.equal(state.phase, "playing", "p2 has not finished yet");

  // p2 cracks it on its 2nd attempt — fewer than p1 — so p2 wins once everyone is done.
  state = move(state, "p2", [4, 4, 4, 4], NOW + 4).state;
  const done = move(state, "p2", SECRET, NOW + 5).state;
  assert.equal(done.phase, "finished");
  assert.equal(done.winner, "p2", "two attempts beats three");
});

test("a tie on attempts goes to whoever solved first", () => {
  let state = newState({ players: ["p1", "p2"] });
  state = move(state, "p1", [5, 5, 5, 5], NOW + 1).state; // miss
  state = move(state, "p1", SECRET, NOW + 2).state; // p1 solves in 2
  state = move(state, "p2", [5, 5, 5, 5], NOW + 3).state; // miss
  const done = move(state, "p2", SECRET, NOW + 4).state; // p2 solves in 2, but later
  assert.equal(done.phase, "finished");
  assert.equal(done.winner, "p1", "same attempt count, solved earlier wins");
});

test("a player who already cracked the code cannot keep guessing", () => {
  const solved = move(newState({ players: ["p1", "p2"] }), "p1", SECRET, NOW + 1000).state;
  const again = engine.applyMove(solved, { playerId: "p1", move: [0, 0, 0, 0], now: NOW + 2000 });
  assert.equal(again.error.code, "already_solved");
});

test("a deadline still names the fewest-attempt solver instead of a draw", () => {
  let state = newState({ players: ["p1", "p2"] });
  state = move(state, "p1", SECRET, NOW + 1000).state; // p1 cracked it; p2 still playing
  const late = engine.tick(state, state.deadlineAt);
  assert.equal(late.state.phase, "finished");
  assert.equal(late.state.winner, "p1", "running out of time does not erase a crack");
  assert.equal(late.events[0].reason, "win");
});

