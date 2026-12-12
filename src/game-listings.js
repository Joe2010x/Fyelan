/**
 * Game listings (`/api/games`) — Unit A of `docs/roadmap-admin-games-modes.md`.
 *
 * A build is immutable and content-addressed (D47); a published artifact is an immutable snapshot
 * (D48). Visibility is mutable state, so it lives on a third, small row: a **listing** points at the
 * build that plays and, once public, at the tested artifact that froze it.
 *
 *   POST   /api/games               { buildId, title?, summary?, visibility? } → publish or park
 *   GET    /api/games               the public list (private rows are never returned)
 *   GET    /api/games/mine          the caller's listings, including private
 *   GET    /api/games/<slug>        one listing (private = owner only, 404 for everyone else)
 *   GET    /api/games/<slug>/source engine source + manifest + ui + report (public or owner)
 *   PATCH  /api/games/<slug>        title / summary / visibility (owner)
 *   DELETE /api/games/<slug>        unpublish (owner; the build and the artifact stay)
 *
 * Rules that matter:
 *   - publishing is idempotent per build: the same build updates its existing listing, so a double
 *     click cannot create two entries (the artifact id is derived from build + author too, D48);
 *   - `visibility: "public"` runs the artifact gate — a build that is not `tested` is refused (422),
 *     and a public listing always carries `artifact_id`;
 *   - the slug is stable: renaming a game does not change its URL;
 *   - another user's row is a 404, never a 403 (no existence leak);
 *   - a banned author's games disappear from the public list and the public read (the admin action
 *     in Unit B only flips `user.banned`);
 *   - the spec is never returned: it is the author's design, not part of the playable contract.
 * `src/` stays ESM.
 */
import buildModule from "../promptplay/build.js";
import safety from "../promptplay/safety.js";
import { cleanTitle, currentUserId, json, MAX_BODY_BYTES } from "./design-draft.js";

const MAX_LISTINGS = 50;
const MAX_PUBLIC = 20;
const MAX_SUMMARY = 280;
const MAX_ICON = 40;
const PAGE_DEFAULT = 12;
const PAGE_MAX = 50;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const RESERVED_SLUGS = new Set(["mine", "new"]);
const VISIBILITIES = new Set(["public", "private"]);

const LISTING_COLUMNS = `l.id, l.slug, l.title, l.summary, l.icon, l.visibility,
       l.build_id AS buildId, l.artifact_id AS artifactId, l.user_id AS userId,
       l.created_at AS createdAt, l.updated_at AS updatedAt, l.published_at AS publishedAt,
       u.name AS authorName, COALESCE(u.banned, 0) AS authorBanned`;

/** `/api/games` | `/api/games/<slug>` | `/api/games/<slug>/<action>`. */
function segments(url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", "games", slug?, action?]
  return { slug: parts[2] || null, action: parts[3] || null, extra: parts[4] || null };
}

function text(value, max) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed.slice(0, max);
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function cleanVisibility(value) {
  return VISIBILITIES.has(value) ? value : null;
}

/**
 * The same deterministic content gate the design conversation uses (D24). A title or summary that
 * hits it is a soft refusal — the author can reword — never a silent rewrite.
 */
function unsafeText(...values) {
  for (const value of values) {
    if (typeof value !== "string" || value.trim() === "") continue;
    const verdict = safety.checkText(value);
    if (!verdict.ok) return verdict;
  }
  return null;
}

function pageSize(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 1) return PAGE_DEFAULT;
  return Math.min(PAGE_MAX, Math.trunc(number));
}

function pageOffset(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.trunc(number);
}

/** A URL-safe base from the title; a non-Latin title falls back to the build id. */
function slugBase(title, seed) {
  const ascii = String(title || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  if (ascii) return ascii;
  const tail = String(seed || "").replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase();
  return tail ? `game-${tail}` : "game";
}

/** A free slug: the base, then `-2`, `-3`… A reserved word is treated as taken. */
async function uniqueSlug(env, base) {
  for (let suffix = 1; suffix <= 20; suffix += 1) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`.slice(0, 64);
    if (!SLUG_PATTERN.test(candidate) || RESERVED_SLUGS.has(candidate)) continue;
    const row = await env.DB.prepare("SELECT id, slug FROM game_listings WHERE slug = ?").bind(candidate).first();
    if (!row) return candidate;
  }
  return `${base.slice(0, 48)}-${crypto.randomUUID().slice(0, 6)}`;
}

/** The title/summary/icon a listing starts with: the request body, then the build, then the spec. */
function desiredTitle(body, manifest, spec) {
  return cleanTitle(body && body.title)
    || cleanTitle(manifest.name)
    || cleanTitle(spec.meta && spec.meta.name)
    || "Untitled";
}

function desiredSummary(body, manifest, spec) {
  return text(body && body.summary, MAX_SUMMARY)
    ?? text(manifest.summary, MAX_SUMMARY)
    ?? text(spec.meta && spec.meta.summary, MAX_SUMMARY);
}

function desiredIcon(body, manifest, spec) {
  return text(body && body.icon, MAX_ICON)
    ?? text(spec.rules && spec.rules.mechanicKind, MAX_ICON)
    ?? text(manifest.mechanic, MAX_ICON)
    ?? "game";
}

/** The build a listing plays. Owner-only reads go through this, then the caller checks `userId`. */
function buildRow(env, id) {
  return env.DB.prepare(
    `SELECT id, user_id AS userId, status, spec, spec_hash AS specHash, manifest, ui,
            engine_source AS engineSource, test_report AS testReport,
            generator_version AS generatorVersion
       FROM builds WHERE id = ?`,
  ).bind(id).first();
}

/**
 * The publish gate (D48): a public listing always points at a tested artifact. The id is derived
 * from (build, author), so publishing the same build twice is one row — `INSERT OR IGNORE`.
 */
async function ensureArtifact(env, userId, build, title) {
  const artifactId = await buildModule.sha256(`${build.id}:${userId}`);
  const now = Date.now();
  const provenance = {
    generatorVersion: build.generatorVersion,
    report: parseJson(build.testReport, null),
    publishedAt: now,
    publishedBy: userId,
  };
  await env.DB.prepare(
    `INSERT OR IGNORE INTO artifacts
       (id, build_id, user_id, title, spec_hash, parent_artifact_id, provenance, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(artifactId, build.id, userId, title, build.specHash, null, JSON.stringify(provenance), now)
    .run();
  return artifactId;
}

/** One listing with its author, or null. The author is joined, never copied into the row. */
function listingRow(env, slug) {
  return env.DB.prepare(
    `SELECT ${LISTING_COLUMNS}
       FROM game_listings l LEFT JOIN "user" u ON u.id = l.user_id
      WHERE l.slug = ?`,
  ).bind(slug).first();
}

async function countListings(env, userId) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM game_listings WHERE user_id = ?")
    .bind(userId)
    .first();
  return Number(row && row.n) || 0;
}

async function countPublic(env, userId) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM game_listings WHERE user_id = ? AND visibility = 'public'",
  )
    .bind(userId)
    .first();
  return Number(row && row.n) || 0;
}

/** Private rows are visible to their owner only; a banned author is hidden from everyone else. */
function visibleTo(row, userId) {
  if (!row) return false;
  if (row.userId === userId) return true;
  if (Number(row.authorBanned) === 1) return false;
  return row.visibility === "public";
}

function publicGame(row) {
  return {
    slug: row.slug,
    title: row.title,
    summary: row.summary ?? null,
    icon: row.icon ?? null,
    author: { name: row.authorName ?? null },
    publishedAt: Number(row.publishedAt) || null,
  };
}

function ownerGame(row) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary ?? null,
    icon: row.icon ?? null,
    visibility: row.visibility,
    buildId: row.buildId,
    artifactId: row.artifactId ?? null,
    designId: row.designId ?? null,
    createdAt: Number(row.createdAt) || null,
    updatedAt: Number(row.updatedAt) || null,
    publishedAt: Number(row.publishedAt) || null,
    playUrl: row.visibility === "public" ? `/g/${row.slug}` : null,
  };
}

async function readBody(request) {
  let raw;
  try {
    raw = await request.text();
  } catch {
    return { error: json({ error: "bad_body" }, 400) };
  }
  if (raw.length > MAX_BODY_BYTES) return { error: json({ error: "too_large" }, 413) };
  if (raw.trim() === "") return { body: {} };
  try {
    return { body: JSON.parse(raw) };
  } catch {
    return { error: json({ error: "bad_json" }, 400) };
  }
}

/** Create a listing for a tested build, or update the one this build already owns (idempotent). */
async function createListing(env, userId, body) {
  const buildId = typeof body.buildId === "string" ? body.buildId.slice(0, 80) : "";
  if (buildId === "") return { error: "bad_build", status: 400 };

  const build = await buildRow(env, buildId);
  // Another user's build is a 404, not a 403 — the same rule every owner-only row follows.
  if (!build || build.userId !== userId) return { error: "not_found", status: 404 };
  if (build.status !== "tested") return { error: "build_not_tested", status: 422 };

  const spec = parseJson(build.spec, {}) || {};
  const manifest = parseJson(build.manifest, {}) || {};
  const title = desiredTitle(body, manifest, spec);
  const summary = desiredSummary(body, manifest, spec);
  const icon = desiredIcon(body, manifest, spec);
  const unsafe = unsafeText(title, summary);
  if (unsafe) return { error: "blocked_text", status: 422, category: unsafe.category };
  const visibility = body.visibility === undefined ? "private" : cleanVisibility(body.visibility);
  if (!visibility) return { error: "bad_visibility", status: 422 };

  const existing = await env.DB.prepare(
    `SELECT id, slug, artifact_id AS artifactId, visibility, created_at AS createdAt
       FROM game_listings WHERE user_id = ? AND build_id = ?`,
  )
    .bind(userId, buildId)
    .first();

  const alreadyPublic = Boolean(existing && existing.visibility === "public");
  if (visibility === "public" && !alreadyPublic && (await countPublic(env, userId)) >= MAX_PUBLIC) {
    return { error: "too_many_public", status: 422 };
  }
  if (!existing && (await countListings(env, userId)) >= MAX_LISTINGS) {
    return { error: "too_many_listings", status: 422 };
  }

  const now = Date.now();
  const artifactId = visibility === "public"
    ? await ensureArtifact(env, userId, build, title)
    : (existing && existing.artifactId) || null;
  const publishedAt = visibility === "public" ? now : null;

  if (existing) {
    await env.DB.prepare(
      `UPDATE game_listings
          SET title = ?, summary = ?, icon = ?, visibility = ?, artifact_id = ?, published_at = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`,
    )
      .bind(title, summary, icon, visibility, artifactId, publishedAt, now, existing.id, userId)
      .run();
    return {
      game: ownerGame({
        id: existing.id, slug: existing.slug, title, summary, icon, visibility,
        buildId, artifactId, createdAt: existing.createdAt, updatedAt: now, publishedAt,
      }),
    };
  }

  const slug = await uniqueSlug(env, slugBase(title, buildId));
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO game_listings
       (id, slug, user_id, build_id, artifact_id, title, summary, icon, visibility, created_at, updated_at, published_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, slug, userId, buildId, artifactId, title, summary, icon, visibility, now, now, publishedAt)
    .run();
  return {
    game: ownerGame({
      id, slug, title, summary, icon, visibility, buildId, artifactId,
      createdAt: now, updatedAt: now, publishedAt,
    }),
  };
}

/** The public list: public rows of non-banned authors, newest first, paged by numeric cursor. */
async function listPublic(env, url) {
  const limit = pageSize(url.searchParams.get("limit"));
  const offset = pageOffset(url.searchParams.get("cursor"));
  const { results } = await env.DB.prepare(
    `SELECT ${LISTING_COLUMNS}
       FROM game_listings l LEFT JOIN "user" u ON u.id = l.user_id
      WHERE l.visibility = 'public' AND COALESCE(u.banned, 0) = 0
      ORDER BY l.published_at DESC, l.rowid DESC
      LIMIT ? OFFSET ?`,
  )
    .bind(limit, offset)
    .all();
  const rows = Array.isArray(results) ? results : [];
  return json({
    games: rows.map(publicGame),
    nextCursor: rows.length === limit ? String(offset + rows.length) : null,
  });
}

async function listMine(env, userId) {
  // `designId` comes from the build, so the profile can show every Studio project beside its listing
  // (a project with no listing is a draft). The join is left: a build row is not required to exist.
  const { results } = await env.DB.prepare(
    `SELECT l.id, l.slug, l.title, l.summary, l.icon, l.visibility,
            l.build_id AS buildId, l.artifact_id AS artifactId, b.design_id AS designId,
            l.created_at AS createdAt, l.updated_at AS updatedAt, l.published_at AS publishedAt
       FROM game_listings l LEFT JOIN builds b ON b.id = l.build_id
      WHERE l.user_id = ? ORDER BY l.updated_at DESC LIMIT ?`,
  )
    .bind(userId, MAX_LISTINGS)
    .all();
  return (Array.isArray(results) ? results : []).map(ownerGame);
}

async function getOne(env, slug, userId) {
  const row = await listingRow(env, slug);
  if (!visibleTo(row, userId)) return json({ error: "not_found" }, 404);
  return row.userId === userId ? json({ game: ownerGame(row) }) : json({ game: publicGame(row) });
}

/** The playable contract only — the manifest, the ui and the engine source. Never the spec. */
async function getSource(env, slug, userId) {
  const row = await listingRow(env, slug);
  if (!visibleTo(row, userId)) return json({ error: "not_found" }, 404);
  const build = await buildRow(env, row.buildId);
  if (!build) return json({ error: "not_found" }, 404);
  return json({
    game: publicGame(row),
    source: {
      buildId: build.id,
      engineSource: build.engineSource,
      manifest: parseJson(build.manifest, null),
      ui: parseJson(build.ui, null),
      report: parseJson(build.testReport, null),
      specHash: build.specHash,
      generatorVersion: build.generatorVersion,
    },
  });
}

/** Rename, re-describe or change visibility. The slug — the public URL — never changes. */
async function patchListing(env, slug, userId, body) {
  const row = await listingRow(env, slug);
  if (!row || row.userId !== userId) return { error: "not_found", status: 404 };

  const title = body.title === undefined ? row.title : cleanTitle(body.title);
  if (!title) return { error: "invalid_title", status: 422 };
  const summary = body.summary === undefined ? (row.summary ?? null) : text(body.summary, MAX_SUMMARY);
  const unsafe = unsafeText(title, summary);
  if (unsafe) return { error: "blocked_text", status: 422, category: unsafe.category };
  const visibility = body.visibility === undefined ? row.visibility : cleanVisibility(body.visibility);
  if (!visibility) return { error: "bad_visibility", status: 422 };

  let artifactId = row.artifactId ?? null;
  if (visibility === "public" && row.visibility !== "public") {
    if ((await countPublic(env, userId)) >= MAX_PUBLIC) return { error: "too_many_public", status: 422 };
    const build = await buildRow(env, row.buildId);
    if (!build || build.status !== "tested") return { error: "build_not_tested", status: 422 };
    artifactId = await ensureArtifact(env, userId, build, title);
  }

  const now = Date.now();
  const publishedAt = visibility === "public" ? (Number(row.publishedAt) || now) : null;
  await env.DB.prepare(
    `UPDATE game_listings
        SET title = ?, summary = ?, visibility = ?, artifact_id = ?, published_at = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`,
  )
    .bind(title, summary, visibility, artifactId, publishedAt, now, row.id, userId)
    .run();
  return {
    game: ownerGame({ ...row, title, summary, visibility, artifactId, publishedAt, updatedAt: now }),
  };
}

/** Unpublish: the listing goes, the build and the artifact stay (a fork may still point at them). */
async function removeListing(env, slug, userId) {
  const result = await env.DB.prepare("DELETE FROM game_listings WHERE slug = ? AND user_id = ?")
    .bind(slug, userId)
    .run();
  if (!result || !result.meta || Number(result.meta.changes) === 0) {
    return { error: "not_found", status: 404 };
  }
  return { ok: true };
}

/** Entry point for `/api/games*`; `src/index.js` routes it. */
export async function handleGameListings(request, env, url) {
  if (!env.DB) return json({ error: "no_database" }, 503);
  const { slug, action, extra } = segments(url);
  if (extra) return json({ error: "not_found" }, 404);

  let userId = null;
  try {
    userId = await currentUserId(env, request);
  } catch {
    userId = null;
  }

  try {
    if (!slug && request.method === "GET") return await listPublic(env, url);

    if (!slug && request.method === "POST") {
      if (!userId) return json({ error: "unauthenticated" }, 401);
      const parsed = await readBody(request);
      if (parsed.error) return parsed.error;
      const created = await createListing(env, userId, parsed.body || {});
      if (created.error) {
        return json(created.category ? { error: created.error, category: created.category } : { error: created.error }, created.status);
      }
      return json({ game: created.game });
    }

    if (slug === "mine" && !action && request.method === "GET") {
      if (!userId) return json({ error: "unauthenticated" }, 401);
      return json({ games: await listMine(env, userId) });
    }

    if (slug && SLUG_PATTERN.test(slug)) {
      if (!action && request.method === "GET") return await getOne(env, slug, userId);
      if (action === "source" && request.method === "GET") return await getSource(env, slug, userId);

      if (!action && request.method === "PATCH") {
        if (!userId) return json({ error: "unauthenticated" }, 401);
        const parsed = await readBody(request);
        if (parsed.error) return parsed.error;
        const patched = await patchListing(env, slug, userId, parsed.body || {});
        if (patched.error) {
          return json(patched.category ? { error: patched.error, category: patched.category } : { error: patched.error }, patched.status);
        }
        return json({ game: patched.game });
      }

      if (!action && request.method === "DELETE") {
        if (!userId) return json({ error: "unauthenticated" }, 401);
        const removed = await removeListing(env, slug, userId);
        if (removed.error) return json({ error: removed.error }, removed.status);
        return json(removed);
      }
    }

    if (slug && !SLUG_PATTERN.test(slug)) return json({ error: "not_found" }, 404);
  } catch {
    return json({ error: "storage_failed" }, 503);
  }

  return json({ error: "method_not_allowed" }, 405);
}


