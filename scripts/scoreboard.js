/**
 * The shared scoreboard standard.
 *
 * Every game — solo or room — reports results in one shape so a future account/profile page can
 * aggregate them without a per-game special case (docs: the standard is "matches + per player
 * wins/played/winRate"):
 *
 *   { matches: number, players: [{ id, name, wins, played, winRate }] }
 *
 * `winRate` is `wins / played` and is `null` (rendered as "—") when nothing has been played yet.
 * The room runtime's `GET /rooms/<code>/board` already returns this data (with `playerId` as the
 * key), so `fromRoomBoard` is the one adapter that normalises it into the standard.
 *
 * Pure and UMD-wrapped: usable from `node --test` and as a plain `<script>` on the site.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanScoreboard = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const STORAGE_PREFIX = "fyelan:score:";

  function num(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  }

  function rateValue(wins, played) {
    return played > 0 ? wins / played : null;
  }

  function rateOf(value, wins, played) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    return rateValue(wins, played);
  }

  /** A fresh scoreboard seeded with the given players (all zeroed). */
  function create(players = []) {
    return {
      matches: 0,
      players: players.map((player) => ({
        id: String(player.id),
        name: String(player.name || player.id),
        wins: 0,
        played: 0,
        winRate: null,
      })),
    };
  }

  /** Normalise arbitrary rows (room board rows use `playerId`) into the standard players list. */
  function fromRows(rows) {
    const list = Array.isArray(rows) ? rows : [];
    return list
      .filter((row) => row && typeof row === "object")
      .map((row) => {
        const id = String(row.id ?? row.playerId ?? "");
        const wins = num(row.wins);
        const played = num(row.played);
        return {
          id,
          name: String(row.name ?? id),
          wins,
          played,
          winRate: rateOf(row.winRate, wins, played),
        };
      })
      .filter((entry) => entry.id !== "");
  }

  /** `GET /rooms/<code>/board` → the standard scoreboard. */
  function fromRoomBoard(body) {
    const safe = body && typeof body === "object" ? body : {};
    return { matches: num(safe.matches), players: fromRows(safe.players) };
  }

  function ensurePlayer(scoreboard, id, name) {
    let entry = scoreboard.players.find((player) => player.id === id);
    if (!entry) {
      entry = { id, name: name || id, wins: 0, played: 0, winRate: null };
      scoreboard.players.push(entry);
    }
    return entry;
  }

  /**
   * Record one finished game. Every `playerId` gets `played + 1`; the `winnerId` also gets
   * `wins + 1`. A draw passes `winnerId: null`. Returns a new scoreboard (the input is untouched).
   */
  function record(scoreboard, { playerIds = [], winnerId = null, names = {} } = {}) {
    const next = { matches: num(scoreboard.matches) + 1, players: scoreboard.players.map((p) => ({ ...p })) };
    for (const id of playerIds) {
      const entry = ensurePlayer(next, id, names[id]);
      entry.played += 1;
      if (winnerId && id === winnerId) entry.wins += 1;
    }
    for (const entry of next.players) entry.winRate = rateValue(entry.wins, entry.played);
    return next;
  }

  function entry(scoreboard, id) {
    return scoreboard.players.find((player) => player.id === id) || null;
  }

  /** Best first: wins, then win rate, then games played. */
  function sorted(scoreboard) {
    return [...scoreboard.players].sort(
      (a, b) => b.wins - a.wins || (b.winRate ?? -1) - (a.winRate ?? -1) || b.played - a.played,
    );
  }

  function storageKey(gameId) {
    return `${STORAGE_PREFIX}${gameId}`;
  }

  /** Read a scoreboard from storage; returns null on missing or malformed data. */
  function load(storage, key) {
    try {
      const raw = storage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.players)) return null;
      return { matches: num(parsed.matches), players: fromRows(parsed.players) };
    } catch {
      return null;
    }
  }

  function save(storage, key, scoreboard) {
    try {
      storage.setItem(key, JSON.stringify({ matches: num(scoreboard.matches), players: scoreboard.players }));
    } catch {
      /* private browsing: the in-memory board still works for this session */
    }
  }

  /** `0.666…` → `"67%"`; a rate that is not a finite number renders as a dash. */
  function formatRate(rate) {
    if (typeof rate !== "number" || !Number.isFinite(rate)) return "—";
    return `${Math.round(rate * 100)}%`;
  }

  return {
    STORAGE_PREFIX,
    create,
    fromRows,
    fromRoomBoard,
    record,
    entry,
    sorted,
    load,
    save,
    storageKey,
    rateValue,
    formatRate,
  };
});
