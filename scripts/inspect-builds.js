#!/usr/bin/env node
/**
 * Pull generated builds (spec, engine source, prompt, trace) out of D1 for study (D59).
 *
 * The question "why is this simple Sudoku game badly designed?" cannot be answered from the page
 * alone: the engine source is there, but the prompt, the model's thinking and the failed attempts
 * live in `builds.prompt_system` / `prompt_user` / `trace` (migration 0013 onward). This script is
 * read-only: it runs a SELECT through `wrangler d1 execute --json` and writes one JSON file with the
 * builds plus a small static analysis of each engine source.
 *
 *   npm run inspect:builds -- --latest grid-deduction
 *   npm run inspect:builds -- --design <design-id>
 *   npm run inspect:builds -- --build <build-id>
 *   npm run inspect:builds -- --latest-failure                    # failed compiles (0014)
 *   npm run inspect:builds -- --failures --design <design-id>     # failed compiles of one project
 *   npm run inspect:builds -- --local --latest grid-deduction     # the local D1 instead of remote
 *   npm run inspect:builds -- --file /tmp/fyelan-builds.json      # re-analyse a saved dump
 *
 * Options: --out <path> (default /tmp/fyelan-builds.json), --limit <n> (default 5).
 * A build stored before migration 0013 has no prompt/trace; the analysis still runs on its source.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");

const SAFE = /^[A-Za-z0-9_-]+$/;

/**
 * The text of the brace block that starts at `start`, string literals and comments skipped, so a
 * signal found inside it really belongs to that function. A fixed character window crossed the
 * closing brace and read the *next* function's `createElement` as a per-frame rebuild (D66).
 */
function braceBlock(text, start) {
  let depth = 0;
  let quote = null;
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      if (ch === "\\") index += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "\"" || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "/" && text[index + 1] === "/") {
      index = text.indexOf("\n", index);
      if (index < 0) break;
      continue;
    }
    if (ch === "/" && text[index + 1] === "*") {
      index = text.indexOf("*/", index + 2);
      if (index < 0) break;
      index += 1;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return text.slice(start);
}

/** The bodies of every `function <name>(…) { … }` declaration named in `names`. */
function functionBodies(text, names) {
  const bodies = [];
  const pattern = new RegExp(`function\\s+(?:${names.join("|")})\\s*\\([^)]*\\)\\s*\\{`, "g");
  let match = pattern.exec(text);
  while (match) {
    bodies.push(braceBlock(text, match.index + match[0].length - 1));
    match = pattern.exec(text);
  }
  return bodies;
}

/**
 * The static analysis of one engine source: cheap, deterministic signals for the defects the
 * mount smoke (promptplay/mountsmoke.js) now rejects. Exported so a test can pin them.
 */
function analyze(source) {
  const text = typeof source === "string" ? source : "";
  const lines = text.split("\n").length;
  const usesFrameLoop = /requestAnimationFrame/.test(text);
  // The old reference shape cleared the surface inside a render() called from the frame loop. A
  // one-time `surface.textContent = ""` in mount() is fine — the first version of this analysis
  // flagged every engine that built its DOM once in mount (measured on the D59 engines). The scan
  // is bounded to the function's own body: `loop() { … }` followed by mount()'s `createElement`
  // is not a rebuild, and a window that crosses the closing brace said it was. The clear also has
  // to refill in the same body: a render() that empties the status line before writing it is not a
  // rebuild (the D63 falling-blocks engines were flagged for exactly that).
  const CLEARS = /textContent\s*=\s*["'`]{2}|replaceChildren\s*\(/;
  const REFILLS = /createElement\s*\(|appendChild\s*\(|\.append\s*\(/;
  const clearsInFrame = functionBodies(text, ["render", "paint", "draw", "loop", "frame", "tick"])
    .some((body) => CLEARS.test(body) && REFILLS.test(body));
  // A node built inside the frame's own render is replaced every frame just as a cleared surface
  // is; the mount smoke decides (the node rendered after the first frame must still be attached).
  const createsInRender = functionBodies(text, ["render", "paint", "draw", "loop"])
    .some((body) => /createElement\s*\(/.test(body));
  const clearsContent = /textContent\s*=\s*["']{2}/.test(text) || /replaceChildren\s*\(/.test(text);
  const exported = (text.match(/export\s*\{([^}]*)\}/) || [])[1] || "";
  const exportedNames = exported.split(",").map((name) => name.trim()).filter(Boolean);
  return {
    lines,
    usesFrameLoop,
    clearsContent,
    clearsInFrame,
    createsInRender,
    suggestsPerFrameRebuild: usesFrameLoop && (clearsInFrame || createsInRender),
    hasPlace: /function\s+place\s*\(/.test(text),
    hasErase: /function\s+erase\s*\(/.test(text),
    hasWithDifficulty: /function\s+withDifficulty\s*\(/.test(text),
    exportsCellVerbs: ["place", "erase", "withDifficulty"].every((name) => exportedNames.includes(name)),
    usesLook: /config\.look/.test(text),
    usesGroups: /config\.board\.groups/.test(text),
  };
}

function sqlFor({ design, build, latest }, limit) {
  const columns = "id, created_at, spec, engine_source, test_report, prompt_system, prompt_user, trace";
  if (build) return `SELECT ${columns} FROM builds WHERE id = '${build}' LIMIT 1`;
  if (design) return `SELECT ${columns} FROM builds WHERE design_id = '${design}' ORDER BY created_at DESC LIMIT ${limit}`;
  if (latest) {
    return `SELECT ${columns} FROM builds WHERE json_extract(spec, '$.rules.mechanicKind') = '${latest}' ORDER BY created_at DESC LIMIT ${limit}`;
  }
  return null;
}

/** Failed compiles (migration 0014): the answer to "why did this design not build?". */
function sqlForFailures({ design }, limit) {
  const columns = "id, created_at, user_id, design_id, code, spec, errors, trace";
  if (design) return `SELECT ${columns} FROM compile_failures WHERE design_id = '${design}' ORDER BY created_at DESC LIMIT ${limit}`;
  return `SELECT ${columns} FROM compile_failures ORDER BY created_at DESC LIMIT ${limit}`;
}

function query(sql, local) {
  const args = ["wrangler", "d1", "execute", "fyelan-auth", "--json", "--command", sql, local ? "--local" : "--remote"];
  const out = execFileSync("npx", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) && parsed[0] && Array.isArray(parsed[0].results) ? parsed[0].results : [];
}

function safeJson(value) {
  if (typeof value !== "string") return value || null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** One D1 row → the dump entry (spec, report and trace parsed; source analysed). */
function entryOf(row) {
  const spec = safeJson(row.spec) || {};
  return {
    buildId: row.id,
    createdAt: row.created_at,
    name: spec.meta && spec.meta.name,
    mechanic: spec.rules && spec.rules.mechanicKind,
    spec,
    engineSource: row.engine_source,
    report: safeJson(row.test_report),
    promptSystem: row.prompt_system || null,
    promptUser: row.prompt_user || null,
    trace: safeJson(row.trace),
    analysis: analyze(row.engine_source),
  };
}

function parseArgs(argv) {
  const args = { local: false, limit: 5, out: "/tmp/fyelan-builds.json" };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--local") args.local = true;
    else if (flag === "--design") args.design = argv[index += 1];
    else if (flag === "--build") args.build = argv[index += 1];
    else if (flag === "--latest") args.latest = argv[index += 1];
    else if (flag === "--out") args.out = argv[index += 1];
    else if (flag === "--file") args.file = argv[index += 1];
    else if (flag === "--limit") args.limit = Number(argv[index += 1]) || 5;
    else if (flag === "--failures") args.failures = true;
    else if (flag === "--latest-failure") args.latestFailure = true;
  }
  return args;
}

/** One compile_failures row → the dump entry (spec, errors and trace parsed). */
function failureEntryOf(row) {
  const spec = safeJson(row.spec) || {};
  return {
    failureId: row.id,
    createdAt: row.created_at,
    designId: row.design_id,
    code: row.code || null,
    name: spec.meta && spec.meta.name,
    mechanic: spec.rules && spec.rules.mechanicKind,
    spec,
    errors: safeJson(row.errors) || row.errors || [],
    trace: safeJson(row.trace),
  };
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.file) {
    // Re-analyse a saved dump: patches each entry's analysis from its engineSource.
    const dump = JSON.parse(fs.readFileSync(args.file, "utf8"));
    const entries = (dump.builds || dump).map((entry) => ({ ...entry, analysis: analyze(entry.engineSource) }));
    if (dump.builds) fs.writeFileSync(args.file, JSON.stringify({ ...dump, builds: entries }, null, 2));
    else process.stdout.write(`${JSON.stringify({ builds: entries }, null, 2)}\n`);
    return;
  }
  for (const name of ["design", "build", "latest"]) {
    if (args[name] && !SAFE.test(args[name])) {
      process.stderr.write(`inspect-builds: --${name} must be letters, digits, - or _\n`);
      process.exitCode = 2;
      return;
    }
  }
  if (args.failures || args.latestFailure) {
    const sql = sqlForFailures(args, args.limit);
    let rows;
    try {
      rows = query(sql, args.local);
    } catch (error) {
      process.stderr.write(`inspect-builds: wrangler d1 execute failed (run \`npx wrangler login\`?): ${String(error.message || error).slice(0, 400)}\n`);
      process.exitCode = 1;
      return;
    }
    const failures = rows.map(failureEntryOf);
    fs.writeFileSync(args.out, JSON.stringify({ sql, failures }, null, 2));
    for (const entry of failures) {
      const first = Array.isArray(entry.errors) ? entry.errors[0] || "" : "";
      process.stdout.write(
        `${String(entry.failureId).slice(0, 12)}  ${entry.code || "?"}  ${new Date(entry.createdAt).toISOString()}  ${String(first).slice(0, 110)}\n`,
      );
    }
    process.stdout.write(`wrote ${failures.length} failure(s) to ${args.out}\n`);
    return;
  }
  const sql = sqlFor(args, args.limit);
  if (!sql) {
    process.stderr.write("inspect-builds: give --design <id>, --build <id>, --latest <mechanic>, --latest-failure or --failures (or --file <dump>)\n");
    process.exitCode = 2;
    return;
  }
  let rows;
  try {
    rows = query(sql, args.local);
  } catch (error) {
    process.stderr.write(`inspect-builds: wrangler d1 execute failed (run \`npx wrangler login\`?): ${String(error.message || error).slice(0, 400)}\n`);
    process.exitCode = 1;
    return;
  }
  const builds = rows.map(entryOf);
  fs.writeFileSync(args.out, JSON.stringify({ sql, builds }, null, 2));
  // One readable line per build; the details are in the JSON file.
  for (const entry of builds) {
    const a = entry.analysis;
    process.stdout.write(
      `${entry.buildId.slice(0, 12)}  ${entry.mechanic || "?"}  ${a.lines} lines  ` +
        `place=${a.hasPlace ? "yes" : "no"}  look=${a.usesLook ? "yes" : "no"}  ` +
        `perFrameRebuild=${a.suggestsPerFrameRebuild ? "LIKELY" : "no"}  trace=${entry.trace ? "yes" : "no"}\n`,
    );
  }
  process.stdout.write(`wrote ${builds.length} build(s) to ${args.out}\n`);
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { analyze, sqlFor, sqlForFailures, entryOf, failureEntryOf, parseArgs };
