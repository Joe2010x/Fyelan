const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

/** wrangler.jsonc allows comments; JSON.parse does not, so strip them the cheap way. */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

test("the workflow file is YAML, not a JavaScript file", () => {
  const text = read(".github/workflows/tests.yml");

  // A `/** … */` header copied from the source files makes the whole document unparseable and
  // the run fails in 0 seconds without ever starting a step (engineering-notes P17).
  assert.doesNotMatch(text, /^\s*\/\*/m, "YAML only knows # comments");
  assert.doesNotMatch(text, /\*\//, "no stray */ from a copied JS header");
  assert.doesNotMatch(text, /\t/, "YAML indentation must be spaces");

  assert.match(text, /^name: Tests$/m);
  assert.match(text, /^on:$/m);
  assert.match(text, /^jobs:$/m);
});

test("the workflow runs the same commands as the local loop", () => {
  const text = read(".github/workflows/tests.yml");
  assert.match(text, /npm ci/);
  assert.match(text, /npm test/);
  assert.match(text, /npm run play -- --demo/);
});

test("the worker routes room links through the worker, not the asset handler", () => {
  const config = JSON.parse(stripComments(read("wrangler.jsonc")));

  assert.ok(config.assets.run_worker_first.includes("/api/*"));
  assert.ok(
    config.assets.run_worker_first.includes("/r/*"),
    "without /r/* the shared room link returns 404 (engineering-notes P2)",
  );
});

test("the preview auth url is a preview url, not production", () => {
  const config = JSON.parse(stripComments(read("wrangler.jsonc")));
  const previewUrl = config.previews.vars.BETTER_AUTH_URL;

  assert.equal(typeof previewUrl, "string");
  assert.notEqual(previewUrl, config.vars.BETTER_AUTH_URL, "a preview must not claim the production host");
  assert.match(previewUrl, /workers\.dev$/, "previews live on workers.dev (engineering-notes P6)");
});

test("private directories stay out of the public assets, the room page stays public", () => {
  const entries = read(".assetsignore")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

  for (const dir of ["/src/", "/tests/", "/docs/", "/game/", "/games/", "/database/", "/.github/"]) {
    assert.ok(entries.includes(dir), `${dir} must be excluded from the served assets`);
  }
  assert.ok(!entries.includes("/r/"), "the room page is public, it is the thing people open");
});
