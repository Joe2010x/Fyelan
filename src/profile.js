/**
 * The player profile API: aggregate a signed-in user's game records, and accept new ones.
 *
 * This lives in the Worker (D1) on purpose — game rules run elsewhere, but the profile is account
 * data and accounts stay in D1 (promptplay-platform.md §9). Early access reports results from the
 * browser; the query shape already matches what a server-verified source (M1-5) will fill later,
 * so only the writer changes then, not this reader or the page.
 *
 * `src/` stays ESM and never imports the game runtime (engineering-notes P3).
 */
import { createAuth } from "./auth.js";

const GAME_IDS = new Set(["mastermind", "gomoku", "dino"]);
// `run` = a finished solo score run (dino): played, but neither a win nor a loss.
const RESULTS = new Set(["win", "loss", "draw", "run"]);
const MAX_DETAIL = 120;
const MAX_CLIENT_ID = 64;
const RECENT_LIMIT = 10;

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

/** Keep only fields the profile is allowed to know about. */
function publicUser(user) {
  return {
    id: user.id,
    name: user.name ?? null,
    email: user.email ?? null,
    createdAt: user.createdAt ?? null,
    avatar: user.avatar ?? null,
    bio: user.bio ?? null,
    // Unit B: the caller's own role, so the profile can show the admin entry. It is their record.
    role: user.role ?? "user",
  };
}

/** Validate an inbound result against the same whitelist the client uses. */
function cleanResult(body) {
  if (!body || typeof body !== "object") return null;

  const gameId = typeof body.gameId === "string" ? body.gameId : "";
  if (!GAME_IDS.has(gameId)) return null;

  const result = typeof body.result === "string" ? body.result : "";
  if (!RESULTS.has(result)) return null;

  let score = null;
  if (body.score !== undefined && body.score !== null) {
    const value = Number(body.score);
    if (!Number.isFinite(value) || value < 0) return null;
    score = Math.floor(value);
  }

  const detail = typeof body.detail === "string" ? body.detail.slice(0, MAX_DETAIL) : null;
  const clientId = typeof body.clientId === "string" ? body.clientId.slice(0, MAX_CLIENT_ID) : null;

  return { gameId, result, score, detail, clientId };
}

function rate(wins, played) {
  return played > 0 ? wins / played : null;
}

async function summary(env, user) {
  const [gameRows, recentRows] = await Promise.all([
    env.DB.prepare(
      `SELECT game_id AS gameId,
              COUNT(*) AS played,
              SUM(CASE WHEN result = 'win' THEN 1 ELSE 0 END) AS wins,
              SUM(CASE WHEN result = 'loss' THEN 1 ELSE 0 END) AS losses,
              MAX(score) AS best
       FROM game_results
       WHERE user_id = ?
       GROUP BY game_id`,
    )
      .bind(user.id)
      .all(),
    env.DB.prepare(
      `SELECT game_id AS gameId, result, score, detail, played_at AS playedAt
       FROM game_results
       WHERE user_id = ?
       ORDER BY played_at DESC
       LIMIT ?`,
    )
      .bind(user.id, RECENT_LIMIT)
      .all(),
  ]);

  const rows = gameRows.results || [];
  const games = rows.map((row) => {
    const played = Number(row.played) || 0;
    const wins = Number(row.wins) || 0;
    const losses = Number(row.losses) || 0;
    return {
      id: row.gameId,
      played,
      wins,
      // A win rate is only meaningful between decided (won/lost) games; draws and solo runs stay
      // out of the denominator, so a score game can never drag it to zero.
      winRate: rate(wins, wins + losses),
      best: row.best === null || row.best === undefined ? null : Number(row.best),
    };
  });

  const played = rows.reduce((total, row) => total + (Number(row.played) || 0), 0);
  const wins = rows.reduce((total, row) => total + (Number(row.wins) || 0), 0);
  const losses = rows.reduce((total, row) => total + (Number(row.losses) || 0), 0);

  return json({
    user: publicUser(user),
    totals: { played, wins, winRate: rate(wins, wins + losses) },
    games,
    recent: (recentRows.results || []).map((row) => ({
      gameId: row.gameId,
      result: row.result,
      score: row.score === null || row.score === undefined ? null : Number(row.score),
      detail: row.detail ?? null,
      playedAt: Number(row.playedAt),
    })),
  });
}

async function recordResult(request, env, user) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad_json" }, 400);
  }

  const clean = cleanResult(body);
  if (!clean) return json({ error: "invalid_result" }, 400);

  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO game_results (id, user_id, game_id, result, score, detail, client_id, played_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, client_id) DO NOTHING`,
  )
    .bind(crypto.randomUUID(), user.id, clean.gameId, clean.result, clean.score, clean.detail, clean.clientId, now, now)
    .run();

  return json({ ok: true }, 201);
}

/** Entry point for `/api/profile/*`; `src/index.js` has already checked the bindings exist. */
export async function handleProfile(request, env) {
  const session = await createAuth(env).api.getSession({ headers: request.headers });
  const user = session?.user;
  if (!user) return json({ error: "unauthenticated" }, 401);

  const url = new URL(request.url);

  if (url.pathname === "/api/profile/summary" && request.method === "GET") {
    return summary(env, user);
  }
  if (url.pathname === "/api/profile/results" && request.method === "POST") {
    return recordResult(request, env, user);
  }

  return json({ error: "not_found" }, 404);
}
