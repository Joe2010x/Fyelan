/**
 * Persistence: room snapshots and finished-match history.
 *
 * Uses `node:sqlite` (built into Node 22.5+, stable in 26), so the runtime image needs no native
 * build, no npm dependency and no compiler — the whole point of keeping this container small.
 *
 * Decision D12: everything outside this file talks to `store`, never to SQL, so swapping SQLite
 * for Postgres later is a driver change and nothing else. The room object is already designed to
 * be serialisable (D1), which is why a snapshot is `JSON.stringify(room)` and a restore is a parse.
 */
const { readFileSync, readdirSync, mkdirSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const MIGRATIONS_DIR = join(__dirname, "migrations");

/** `file:/data/x.db` → `/data/x.db`; `:memory:` passes through. */
function normalisePath(url) {
  if (!url) return ":memory:";
  if (url === ":memory:") return url;
  return url.replace(/^file:\/\//, "").replace(/^file:/, "");
}

function migrate(db, migrationsDir) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)",
  );
  const applied = new Set(
    db.prepare("SELECT version FROM schema_version").all().map((row) => Number(row.version)),
  );

  const files = readdirSync(migrationsDir)
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .sort();

  for (const file of files) {
    const version = Number(file.split("_")[0]);
    if (applied.has(version)) continue;

    const sql = readFileSync(join(migrationsDir, file), "utf8");
    db.exec("BEGIN");
    try {
      db.exec(sql);
      db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, ?)").run(version, Date.now());
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw new Error(`migration ${file} failed: ${error.message}`);
    }
  }
}

function createStore({ url = process.env.DATABASE_URL, migrationsDir = MIGRATIONS_DIR } = {}) {
  const path = normalisePath(url);
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });

  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = 2000");
    migrate(db, migrationsDir);
  } catch (error) {
    // A failed migration must not leak the connection: the caller gets the error, and a handle
    // left open would keep the database file locked (and a test's temp dir undeletable on Windows).
    db.close();
    throw error;
  }

  const upsertRoom = db.prepare(
    `INSERT INTO rooms (code, game_id, state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(code) DO UPDATE SET
       state = excluded.state,
       updated_at = excluded.updated_at`,
  );
  const selectRoom = db.prepare("SELECT code, game_id, state, created_at, updated_at FROM rooms WHERE code = ?");
  const selectRooms = db.prepare("SELECT code, game_id, state, created_at, updated_at FROM rooms");
  const removeRoom = db.prepare("DELETE FROM rooms WHERE code = ?");

  const insertMatch = db.prepare(
    `INSERT INTO matches (id, room_code, game_id, game_index, started_at, finished_at, winner_id, finish_reason, secret, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
  );
  const insertPlayer = db.prepare(
    `INSERT INTO match_players (match_id, player_id, name, user_id, device_id, attempts, solved_at, position)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(match_id, player_id) DO NOTHING`,
  );

  function toRoom(row) {
    if (!row) return null;
    return {
      code: row.code,
      gameId: row.game_id,
      state: JSON.parse(row.state),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  return {
    path,

    saveRoom(code, gameId, state, now) {
      upsertRoom.run(code, gameId, JSON.stringify(state), now, now);
    },

    loadRoom(code) {
      return toRoom(selectRoom.get(code));
    },

    listRooms() {
      return selectRooms.all().map(toRoom);
    },

    deleteRoom(code) {
      removeRoom.run(code);
    },

    /**
     * Record a finished match and every participant. Idempotent: replaying the same match (a
     * restored snapshot, a retried event) inserts nothing new.
     */
    recordMatch(match, players, now) {
      db.exec("BEGIN");
      try {
        insertMatch.run(
          match.id,
          match.roomCode,
          match.gameId,
          match.index,
          match.startedAt,
          match.finishedAt,
          match.winnerId ?? null,
          match.finishReason,
          JSON.stringify(match.secret ?? []),
          now,
        );
        players.forEach((player, position) => {
          insertPlayer.run(
            match.id,
            player.id,
            player.name ?? player.id,
            player.userId ?? null,
            player.deviceId ?? null,
            player.attempts ?? 0,
            player.solvedAt ?? null,
            position,
          );
        });
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },

    /** Finished matches recorded for one room — the header of its board. */
    roomMatchCount(code) {
      const row = db.prepare("SELECT COUNT(*) AS total FROM matches WHERE room_code = ?").get(code);
      return Number(row ? row.total : 0);
    },

    /**
     * Wins per player in one room, best first. `minMatches` keeps 1-for-1 records off the board,
     * and `limit` caps the rows so a long-lived room cannot answer with an unbounded list.
     */
    roomLeaderboard(code, { minMatches = 1, limit = 50 } = {}) {
      return db
        .prepare(
          `SELECT player_id AS playerId,
                  MAX(name) AS name,
                  SUM(CASE WHEN matches.winner_id = match_players.player_id THEN 1 ELSE 0 END) AS wins,
                  COUNT(*) AS played,
                  CAST(SUM(CASE WHEN matches.winner_id = match_players.player_id THEN 1 ELSE 0 END) AS REAL) / COUNT(*) AS winRate
           FROM match_players
           JOIN matches ON matches.id = match_players.match_id
           WHERE matches.room_code = ?
           GROUP BY player_id
           HAVING COUNT(*) >= ?
           ORDER BY wins DESC, winRate DESC, played ASC
           LIMIT ?`,
        )
        .all(code, minMatches, limit)
        .map((row) => ({
          playerId: row.playerId,
          name: row.name,
          wins: Number(row.wins),
          played: Number(row.played),
          winRate: Number(row.winRate),
        }));
    },

    close() {
      db.close();
    },
  };
}

module.exports = { MIGRATIONS_DIR, normalisePath, migrate, createStore };

