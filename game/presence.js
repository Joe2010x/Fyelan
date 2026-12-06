/**
 * Presence rules — the only place that knows what being disconnected costs you.
 *
 * Everything here is a pure function of `(players, now)`, so the whole disconnect matrix can be
 * tested by moving `now` instead of sleeping (decisions D6 and D9).
 */

/** How long a dropped socket keeps its player, attempts and wins. */
const GRACE_SECONDS = 30;

/** How long a room with nobody online survives before the runtime drops it. */
const ROOM_TTL_SECONDS = 30 * 60;

function isOnline(player) {
  return player.presence === "online";
}

/** Still part of the room: online or inside the grace window. */
function isPresent(player) {
  return player.presence !== "left";
}

function onlinePlayers(players) {
  return players.filter(isOnline);
}

function presentPlayers(players) {
  return players.filter(isPresent);
}

/** When the grace window closes, or null if the player never dropped. */
function graceDeadline(player) {
  return player.disconnectedAt === null ? null : player.disconnectedAt + GRACE_SECONDS * 1000;
}

function isPastGrace(player, now) {
  const deadline = graceDeadline(player);
  return deadline !== null && now >= deadline;
}

/** Earliest-joined online player — the host hand-off rule. */
function earliestJoinedOnline(players, excludeId = null) {
  let best = null;
  for (const player of players) {
    if (!isOnline(player) || player.id === excludeId) continue;
    if (best === null || player.joinedAt < best.joinedAt) best = player;
  }
  return best;
}

function anyoneOnline(players) {
  return onlinePlayers(players).length > 0;
}

/** `idleSince` bookkeeping: stamped the first moment nobody is online, cleared when someone is. */
function nextIdleSince(idleSince, players, now) {
  if (anyoneOnline(players)) return null;
  return idleSince === null ? now : idleSince;
}

function isRoomExpired(idleSince, now) {
  return idleSince !== null && now - idleSince >= ROOM_TTL_SECONDS * 1000;
}

module.exports = {
  GRACE_SECONDS,
  ROOM_TTL_SECONDS,
  isOnline,
  isPresent,
  onlinePlayers,
  presentPlayers,
  graceDeadline,
  isPastGrace,
  earliestJoinedOnline,
  anyoneOnline,
  nextIdleSince,
  isRoomExpired,
};
