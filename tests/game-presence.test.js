const test = require("node:test");
const assert = require("node:assert/strict");

const room = require("../game/room.js");
const presence = require("../game/presence.js");
const registry = require("../game/registry.js");
const { createRng } = require("../game/rng.js");

const game = registry.loadGame("mastermind");
const T0 = 1_700_000_000_000;

function makeRoom(code = "ABCDE") {
  return room.createRoom({ game, code, now: T0 });
}

function addPlayer(state, name, { at = T0, connectionId = `conn-${name}` } = {}) {
  const result = room.join(state, { game, name, connectionId, now: at, rng: createRng(11) });
  assert.equal(result.error, undefined, `join failed: ${JSON.stringify(result.error)}`);
  return result;
}

/** A guess that cannot be the secret, so it never ends the match by accident. */
function wrongGuess(state) {
  return state.match.state.secret.map((colour) => (colour + 1) % state.match.state.colors);
}

function tick(state, now) {
  return room.tick(state, game, now, createRng(23));
}

test("joining hands out an id and a token, and the token resumes the same player", () => {
  const { room: joined, player } = addPlayer(makeRoom(), "ann", { connectionId: "c1" });
  assert.match(player.id, /^ABCDEp1$/);
  assert.match(player.token, /^[0-9a-f]{32}$/);
  assert.equal(joined.players.length, 1);
  assert.equal(joined.hostId, player.id);

  const resumed = room.connect(joined, {
    game,
    playerId: player.id,
    token: player.token,
    connectionId: "c2",
    now: T0 + 1000,
  });

  assert.equal(resumed.error, undefined);
  assert.equal(resumed.room.players.length, 1, "a resume must not create a second player");
  assert.equal(resumed.room.players[0].presence, "online");
  assert.equal(resumed.room.hostId, player.id);
});

test("a wrong token is rejected instead of impersonating the player", () => {
  const { room: joined, player } = addPlayer(makeRoom(), "ann");
  const wrongToken = player.token.endsWith("0") ? `${player.token.slice(0, -1)}1` : `${player.token.slice(0, -1)}0`;
  const result = room.connect(joined, {
    game,
    playerId: player.id,
    token: wrongToken,
    connectionId: "c2",
    now: T0 + 1000,
  });
  assert.equal(result.error.code, "bad_token");
});

test("a second connection with the same token supersedes the first", () => {
  const { room: joined, player } = addPlayer(makeRoom(), "ann", { connectionId: "tab-1" });

  const second = room.connect(joined, {
    game,
    playerId: player.id,
    token: player.token,
    connectionId: "tab-2",
    now: T0 + 1000,
  });

  assert.deepEqual(second.superseded, ["tab-1"]);
  assert.equal(second.room.players[0].connectionId, "tab-2");
});

test("duplicate names get a numeric suffix and never exceed ten characters", () => {
  let state = makeRoom();
  const first = addPlayer(state, "joe", { at: T0 });
  state = first.room;
  const second = addPlayer(state, "joe", { at: T0 + 1 });
  state = second.room;
  const third = addPlayer(state, "joe", { at: T0 + 2 });

  assert.equal(first.player.name, "joe");
  assert.equal(second.player.name, "joe1");
  assert.equal(third.player.name, "joe2");

  const long = addPlayer(makeRoom("ZZZZZ"), "abcdefghij");
  assert.equal(long.player.name, "abcdefghij");
  const longDuplicate = addPlayer(long.room, "abcdefghij");
  assert.equal(longDuplicate.player.name, "abcdefghi1");
  assert.equal(longDuplicate.player.name.length, room.NAME_MAX);
});

test("names are validated instead of sanitised silently", () => {
  const state = makeRoom();
  for (const name of ["", "   ", "abcdefghijk", "bad$name", 42, null]) {
    const result = room.join(state, { game, name, now: T0, rng: createRng(3) });
    assert.equal(result.error.code, "bad_name", `${JSON.stringify(name)} should be refused`);
  }
});

test("runs of whitespace inside a name collapse into a single space", () => {
  const joined = addPlayer(makeRoom(), "tab\there", { at: T0 });
  assert.equal(joined.player.name, "tab here");
});

test("the room is capped by the game's player maximum", () => {
  let state = makeRoom();
  for (let index = 0; index < game.manifest.players.max; index += 1) {
    state = addPlayer(state, `p${index}`, { at: T0 + index }).room;
  }
  const overflow = room.join(state, { game, name: "late", now: T0 + 100, rng: createRng(5) });
  assert.equal(overflow.error.code, "room_full");
});

test("a dropped socket keeps the player for the grace window, then they are gone", () => {
  const { room: joined, player } = addPlayer(makeRoom(), "ann", { connectionId: "c1" });
  const dropped = room.disconnect(joined, { connectionId: "c1", now: T0 + 1000 });

  assert.equal(dropped.room.players[0].presence, "disconnected");
  assert.equal(dropped.room.players[0].disconnectedAt, T0 + 1000);

  const stillThere = tick(dropped.room, T0 + 1000 + (presence.GRACE_SECONDS - 1) * 1000);
  assert.equal(stillThere.room.players[0].presence, "disconnected", "still inside the grace window");

  const gone = tick(stillThere.room, T0 + 1000 + presence.GRACE_SECONDS * 1000);
  assert.equal(gone.room.players[0].presence, "left");

  const tooLate = room.connect(gone.room, {
    game,
    playerId: player.id,
    token: player.token,
    connectionId: "c9",
    now: T0 + 60_000,
  });
  assert.equal(tooLate.error.code, "player_gone");
});

test("attempts and wins survive a disconnect and a reconnect", () => {
  const { room: joined, player } = addPlayer(makeRoom(), "ann", { connectionId: "c1" });
  let state = tick(joined, T0).room;
  assert.equal(state.match !== null, true, "the scheduler starts the first match");

  const won = room.submitMove(state, {
    game,
    playerId: player.id,
    move: state.match.state.secret,
    now: T0 + 1000,
  });
  assert.equal(won.error, undefined);
  state = won.room;
  assert.equal(state.players[0].wins, 1);

  const dropped = room.disconnect(state, { connectionId: "c1", now: T0 + 2000 }).room;
  const resumed = room.connect(dropped, {
    game,
    playerId: player.id,
    token: player.token,
    connectionId: "c2",
    now: T0 + 5000,
  });

  assert.equal(resumed.room.players[0].wins, 1);
  assert.equal(resumed.room.players[0].presence, "online");
  assert.equal(resumed.room.history.length, 1);
});

test("the host passes to the earliest-joined online player", () => {
  let state = addPlayer(makeRoom(), "ann", { at: T0, connectionId: "c-ann" }).room;
  const bob = addPlayer(state, "bob", { at: T0 + 1000, connectionId: "c-bob" });
  state = bob.room;
  const cid = addPlayer(state, "cid", { at: T0 + 2000, connectionId: "c-cid" });
  state = cid.room;

  assert.equal(state.hostId, "ABCDEp1", "the first player hosts");

  const dropped = room.disconnect(state, { connectionId: "c-ann", now: T0 + 3000 }).room;
  const expired = tick(dropped, T0 + 3000 + presence.GRACE_SECONDS * 1000);

  assert.equal(expired.room.hostId, bob.player.id, "bob joined before cid");
  assert.ok(expired.events.some((event) => event.type === "host_changed"));
});

test("leaving hands the host over immediately", () => {
  let state = addPlayer(makeRoom(), "ann", { at: T0, connectionId: "c-ann" }).room;
  const bob = addPlayer(state, "bob", { at: T0 + 1000, connectionId: "c-bob" });
  state = bob.room;

  const left = room.leave(state, { game, playerId: "ABCDEp1", now: T0 + 2000 });

  assert.equal(left.room.hostId, bob.player.id);
  assert.equal(left.room.players.find((player) => player.id === "ABCDEp1").presence, "left");
});

test("a room with nobody online is dropped after the ttl, not before", () => {
  const { room: joined } = addPlayer(makeRoom(), "ann", { connectionId: "c1" });
  const dropped = room.disconnect(joined, { connectionId: "c1", now: T0 + 1000 }).room;

  const first = tick(dropped, T0 + 2000);
  assert.equal(first.room.idleSince, T0 + 1000, "idle starts when the last player drops");

  const later = tick(first.room, T0 + 3000);
  assert.equal(later.room.idleSince, T0 + 1000, "the stamp does not move while idle");

  const almost = tick(later.room, T0 + 1000 + (presence.ROOM_TTL_SECONDS - 1) * 1000);
  assert.equal(almost.dropped, false);

  const expired = tick(almost.room, T0 + 1000 + presence.ROOM_TTL_SECONDS * 1000);
  assert.equal(expired.dropped, true);
  assert.ok(expired.events.some((event) => event.type === "room_expired"));
});

test("a player who leaves is retired from the running match", () => {
  const { room: joined, player } = addPlayer(makeRoom(), "ann", { connectionId: "c1" });
  const state = tick(joined, T0).room;
  assert.ok(state.match, "match is running");

  const left = room.leave(state, { game, playerId: player.id, now: T0 + 1000 });

  assert.equal(left.room.match.state.phase, "finished");
  assert.equal(left.room.match.state.finishReason, "abandoned");
  assert.equal(left.room.history.length, 1);
  assert.equal(left.room.history[0].finishReason, "abandoned");
});

test("a player who joins mid-match is enlisted with a full budget", () => {
  const { room: joined, player } = addPlayer(makeRoom(), "ann", { connectionId: "c1" });
  const state = tick(joined, T0).room;
  const wrong = room.submitMove(state, { game, playerId: player.id, move: wrongGuess(state), now: T0 + 1000 });
  assert.equal(wrong.error, undefined);

  const bob = addPlayer(wrong.room, "bob", { at: T0 + 2000, connectionId: "c-bob" });

  assert.deepEqual(
    Object.keys(bob.room.match.state.players).sort(),
    [player.id, bob.player.id].sort(),
  );
  assert.equal(bob.room.match.state.players[bob.player.id].attempts.length, 0);
  assert.equal(bob.room.players.find((entry) => entry.id === player.id).presence, "online");
});



test("the next match starts by itself once the rematch delay has passed", () => {
  const { room: joined, player } = addPlayer(makeRoom(), "ann", { connectionId: "c1" });
  let state = tick(joined, T0).room;

  state = room.submitMove(state, {
    game,
    playerId: player.id,
    move: state.match.state.secret,
    now: T0 + 1000,
  }).room;
  assert.equal(state.match.state.phase, "finished");
  assert.equal(state.nextMatchAt, T0 + 1000 + game.manifest.limits.rematchSeconds * 1000);

  const tooSoon = tick(state, T0 + 2000);
  assert.equal(tooSoon.room.match.index, 1, "no new match before the countdown ends");
  assert.deepEqual(tooSoon.events, []);

  const restarted = tick(tooSoon.room, state.nextMatchAt);
  assert.equal(restarted.room.match.index, 2);
  assert.equal(restarted.room.match.state.phase, "playing");
  assert.equal(restarted.room.players[0].wins, 1, "wins carry over");
  assert.ok(restarted.events.some((event) => event.type === "match_started"));
});

test("tick is idempotent: same clock, no change, no events", () => {
  const { room: joined } = addPlayer(makeRoom(), "ann", { connectionId: "c1" });
  const state = tick(joined, T0).room;

  const again = tick(state, T0);
  assert.equal(again.room, state, "the same object comes back when nothing changed");
  assert.deepEqual(again.events, []);
  assert.equal(again.dropped, false);
});

test("the snapshot hides the code while playing and shows it when the match is over", () => {
  const { room: joined, player } = addPlayer(makeRoom(), "ann", { connectionId: "c1" });
  const state = tick(joined, T0).room;

  const playing = room.snapshot(state, { game, viewerId: player.id });
  assert.equal(playing.phase, "playing");
  assert.equal(playing.match.secret, null);
  assert.ok(!JSON.stringify(playing).includes(`"secret":[${state.match.state.secret.join(",")}]`));
  assert.equal(playing.you.id, player.id);
  assert.equal(playing.players[0].isHost, true);
  assert.equal(playing.players[0].presence, "online");
  assert.equal(playing.players[0].token, undefined, "tokens never reach another client");

  const finished = room.submitMove(state, {
    game,
    playerId: player.id,
    move: state.match.state.secret,
    now: T0 + 1000,
  }).room;

  const after = room.snapshot(finished, { game, viewerId: player.id });
  assert.equal(after.phase, "finished");
  assert.deepEqual(after.match.secret, finished.match.state.secret);
  assert.equal(after.history.length, 1);
});

test("moves are refused without a match or while disconnected", () => {
  const { room: joined, player } = addPlayer(makeRoom(), "ann", { connectionId: "c1" });

  const noMatch = room.submitMove(joined, { game, playerId: player.id, move: [0, 1, 2, 3], now: T0 });
  assert.equal(noMatch.error.code, "no_match");

  const state = tick(joined, T0).room;
  const dropped = room.disconnect(state, { connectionId: "c1", now: T0 + 1000 }).room;
  const offline = room.submitMove(dropped, { game, playerId: player.id, move: [0, 1, 2, 3], now: T0 + 2000 });
  assert.equal(offline.error.code, "not_online");
});

test("room codes avoid characters that are easy to misread", () => {
  const code = room.generateRoomCode(createRng(99));
  assert.equal(code.length, room.CODE_LENGTH);
  for (const character of code) {
    assert.ok(room.CODE_ALPHABET.includes(character));
  }
  for (const confusing of ["0", "O", "1", "I", "l"]) {
    assert.ok(!room.CODE_ALPHABET.includes(confusing), `${confusing} should not be in the alphabet`);
  }
});

/** A gomoku room with `names` joined, all online, before any match has started. */
function gomokuRoom(names = ["ann", "bob"]) {
  const gomoku = registry.loadGame("gomoku");
  let state = room.createRoom({ game: gomoku, code: "GOM55", now: T0 });
  const players = [];
  names.forEach((name, index) => {
    const joined = room.join(state, {
      game: gomoku,
      name,
      connectionId: `g-${name}-${index}`,
      now: T0,
      rng: createRng(31 + index),
    });
    assert.equal(joined.error, undefined, `join failed: ${JSON.stringify(joined.error)}`);
    state = joined.room;
    players.push(joined.player);
  });
  return { gomoku, state, players, host: state.hostId };
}

test("a room is born with its game's manifest config and the snapshot exposes it", () => {
  const { gomoku, state } = gomokuRoom();
  assert.deepEqual(state.config, gomoku.manifest.config);
  assert.deepEqual(state.config, { shape: "square-15", win: 5 });

  const snap = room.snapshot(state, { game: gomoku, viewerId: state.hostId });
  assert.deepEqual(snap.config, { shape: "square-15", win: 5 }, "the page can show the settings");

  const mastermind = room.createRoom({ game, code: "MM123", now: T0 });
  assert.deepEqual(mastermind.config, game.manifest.config, "any game seeds the config");
});

test("the host changes the settings between matches and the next match uses them", () => {
  const { gomoku, state, players, host } = gomokuRoom();

  const changed = room.updateConfig(state, { game: gomoku, playerId: host, patch: { shape: "diamond-19" } });
  assert.deepEqual(changed.room.config, { shape: "diamond-19", win: 5 }, "one field at a time");
  assert.deepEqual(changed.events, [
    { type: "settings_changed", config: { shape: "diamond-19", win: 5 } },
  ]);
  assert.equal(state.config.shape, "square-15", "the old room object is untouched");

  const both = room.updateConfig(changed.room, {
    game: gomoku,
    playerId: host,
    patch: { shape: "square-15", win: 4 },
  });
  assert.deepEqual(both.room.config, { shape: "square-15", win: 4 });

  const started = room.tick(both.room, gomoku, T0 + 1000, createRng(23));
  const event = started.events.find((entry) => entry.type === "match_started");
  assert.ok(event, "the next tick deals a match");
  assert.equal(started.room.match.state.shape, "square-15");
  assert.equal(started.room.match.state.win, 4, "the new win length reaches the engine");
  assert.equal(started.room.players.length, players.length);
});

test("settings changes are refused for anyone but the host, and while a match runs", () => {
  const { gomoku, state, players, host } = gomokuRoom();

  const guest = room.updateConfig(state, {
    game: gomoku,
    playerId: players[1].id,
    patch: { win: 6 },
  });
  assert.equal(guest.error.code, "not_host");

  const bad = room.updateConfig(state, { game: gomoku, playerId: host, patch: { win: 9 } });
  assert.equal(bad.error.code, "bad_settings");

  const playing = room.tick(state, gomoku, T0 + 1000, createRng(23)).room;
  assert.equal(playing.match.state.phase, "playing");
  const locked = room.updateConfig(playing, { game: gomoku, playerId: host, patch: { win: 6 } });
  assert.equal(locked.error.code, "match_running");

  const mastermind = room.createRoom({ game, code: "MM456", now: T0 });
  const joined = addPlayer(mastermind, "ann", { connectionId: "c9" }).room;
  const noSettings = room.updateConfig(joined, {
    game,
    playerId: joined.hostId,
    patch: { slots: 5 },
  });
  assert.equal(noSettings.error.code, "no_settings", "mastermind has no settings to change");
});

test("the host can start a rematch without waiting out the pause", () => {
  const { gomoku, state, players, host } = gomokuRoom();
  let current = room.tick(state, gomoku, T0 + 1000, createRng(23)).room;
  assert.equal(current.match.index, 1);

  const early = room.rematch(current, {
    game: gomoku,
    playerId: players[1].id,
    now: T0 + 2000,
    rng: createRng(41),
  });
  assert.equal(early.error.code, "not_host");

  const running = room.rematch(current, {
    game: gomoku,
    playerId: host,
    now: T0 + 2000,
    rng: createRng(42),
  });
  assert.equal(running.error.code, "match_running", "the first match is still being played");

  // Finish the first match by deadline, then deal the next one immediately.
  current = room
    .tick(current, gomoku, T0 + 1000 + gomoku.manifest.limits.matchSeconds * 1000, createRng(43))
    .room;
  assert.equal(current.match.state.phase, "finished");

  const next = room.rematch(current, {
    game: gomoku,
    playerId: host,
    now: T0 + 999_999,
    rng: createRng(44),
  });
  assert.equal(next.events[0].type, "match_started");
  assert.equal(next.room.match.index, 2);
  assert.equal(next.room.match.state.phase, "playing");
  assert.equal(next.room.nextMatchAt, null);
  assert.equal(
    next.room.match.id,
    "GOM55-2",
    "the rematch is a normal match, so history and ids stay consistent",
  );
});
