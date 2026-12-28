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

function workflowFiles() {
  return fs
    .readdirSync(path.join(root, ".github/workflows"))
    .filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"));
}

test("every workflow file is YAML, not a JavaScript file", () => {
  const files = workflowFiles();
  assert.ok(files.length >= 2, "expected at least the tests and image workflows");

  for (const file of files) {
    const text = read(`.github/workflows/${file}`);

    // A `/** … */` header copied from the source files makes the whole document unparseable and
    // the run fails in 0 seconds without ever starting a step (engineering-notes P17).
    assert.doesNotMatch(text, /^\s*\/\*/m, `${file}: YAML only knows # comments`);
    assert.doesNotMatch(text, /\*\//, `${file}: no stray */ from a copied JS header`);
    assert.doesNotMatch(text, /\t/, `${file}: YAML indentation must be spaces`);

    assert.match(text, /^name: \S/m, `${file}: needs a name`);
    assert.match(text, /^on:$/m, `${file}: needs a trigger`);
    assert.match(text, /^jobs:$/m, `${file}: needs jobs`);
  }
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
  assert.ok(
    config.assets.run_worker_first.includes("/r"),
    "the bare /r?game=<id> create-room link must reach the worker too",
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

  for (const dir of ["/src/", "/tests/", "/docs/", "/game/", "/games/", "/sandbox/", "/database/", "/.github/"]) {
    assert.ok(entries.includes(dir), `${dir} must be excluded from the served assets`);
  }
  assert.ok(!entries.includes("/r/"), "the room page is public, it is the thing people open");
});

test("the image workflow refuses to push before the container has been proven", () => {
  const text = read(".github/workflows/image.yml");

  assert.match(text, /node game\/containment\.js/);
  assert.match(text, /scripts\/smoke-container\.js/);
  assert.match(text, /packages: write/);
  assert.match(text, /--read-only/);
  assert.ok(
    text.indexOf("docker push") > text.indexOf("smoke-container.js"),
    "the push must come after the smoke test, never before",
  );
});

test("the runtime package pins the same ws as the root package", () => {
  const rootPackage = JSON.parse(read("package.json"));
  const runtimePackage = JSON.parse(read("game/package.json"));

  assert.equal(
    runtimePackage.dependencies.ws,
    rootPackage.dependencies.ws,
    "two lockfiles drift silently; bump both or the image and the tests disagree",
  );
  assert.equal(runtimePackage.dependencies["better-auth"], undefined, "the runtime never needs the auth library");
});

test("the image installs production dependencies only and drops root", () => {
  const dockerfile = read("docker/Dockerfile");

  assert.match(dockerfile, /npm ci --omit=dev/);
  assert.match(dockerfile, /USER 65532:65532/);
  assert.doesNotMatch(dockerfile, /^USER root$/m);
  assert.doesNotMatch(dockerfile, /COPY \. \./, "copy only what the runtime needs, not the whole repo");
  assert.match(dockerfile, /HEALTHCHECK/);
});

test("the docker build context excludes the site, the tests and the secrets", () => {
  const entries = read(".dockerignore")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

  for (const entry of [
    ".git",
    ".dev.vars",
    "node_modules",
    "**/node_modules",
    "/tests",
    "/docs",
    "/package-lock.json",
  ]) {
    assert.ok(entries.includes(entry), `${entry} should be in .dockerignore`);
  }
  for (const needed of ["game", "games", "sandbox"]) {
    assert.ok(!entries.includes(`/${needed}`), `${needed} must stay in the build context`);
  }
});

test("the deploy re-reads the Caddyfile, because a single-file bind mount keeps the old inode", () => {
  const text = read(".github/workflows/image.yml");
  assert.match(
    text,
    /docker compose up -d --force-recreate caddy/,
    "a git switch replaces the Caddyfile's inode; without recreating Caddy the old route survives",
  );
});

test("the deployment keeps rooms on a volume instead of losing them on restart", () => {
  const compose = read("docker/compose.yaml");
  const dockerfile = read("docker/Dockerfile");

  assert.match(compose, /DATABASE_URL: file:\/data\/fyelan\.db/, "the runtime needs a database path");
  assert.match(compose, /fyelan-data:\/data/, "and a volume for it, or every redeploy wipes the rooms");
  assert.match(compose, /^\s+fyelan-data:$/m, "the volume must be declared");

  // The root filesystem is read-only, so the mount point has to exist and belong to the runtime uid.
  assert.match(dockerfile, /mkdir -p \/data && chown 65532:65532 \/data/);
  assert.match(dockerfile, /COPY game\/migrations/, "migrations have to be in the image");
});

test("the compose file keeps the same hardening as the image", () => {
  const compose = read("docker/compose.yaml");

  for (const expected of [
    "read_only: true",
    "cap_drop:",
    "no-new-privileges:true",
    "PUBLIC_ORIGIN:",
    "restart: unless-stopped",
  ]) {
    assert.ok(compose.includes(expected), `compose.yaml should keep ${expected}`);
  }
});


test("the deployment lets the site talk to the runtime", () => {
  const compose = read("docker/compose.yaml");
  const env = read("docker/.env.example");

  // The browser sends Origin: <where the page is saved from>, which is fyelan.com — not the
  // runtime host. Without the site origin in the list every handshake is refused with 403.
  assert.match(compose, /ALLOWED_ORIGINS:/, "compose must pass the allowed page origins");
  assert.match(env, /ALLOWED_ORIGINS=https:\/\/fyelan\.com/, "the site origin must be listed in .env");

  // The runtime must not be published on the host: Caddy is the only way in.
  assert.doesNotMatch(compose, /"8080:8080"/, "the runtime must not publish 8080 on the host");
  assert.match(compose, /expose:/, "the runtime should be reachable only on the compose network");
});

test("the runtime verifies sockets on the host that does not redirect", () => {
  const compose = read("docker/compose.yaml");
  const env = read("docker/.env.example");

  // fyelan.com answers 301 to www.fyelan.com, and a fetch that follows that redirect drops the
  // Cookie header — so an apex SESSION_VERIFY_URL turns every socket into a guest, with no error
  // anywhere (engineering-notes P39).
  const match = compose.match(/SESSION_VERIFY_URL: \$\{SESSION_VERIFY_URL:-([^}]+)\}/);
  assert.ok(match, "compose must give SESSION_VERIFY_URL a default");
  assert.equal(
    match[1].trim(),
    "https://www.fyelan.com/api/session",
    "the default must be the www host: the apex redirects and the cookie is lost on the way",
  );
  assert.doesNotMatch(
    env,
    /SESSION_VERIFY_URL=https:\/\/fyelan\.com/,
    ".env.example must not show the VM an apex URL",
  );
});

test("Caddy terminates TLS for the play subdomain", () => {
  const caddyfile = read("docker/Caddyfile");
  assert.match(caddyfile, /^play\.fyelan\.com \{/m);
  assert.match(caddyfile, /reverse_proxy game:8080/);

  const compose = read("docker/compose.yaml");
  assert.match(compose, /image: caddy:2-alpine/);
  for (const port of ['"80:80"', '"443:443"']) {
    assert.ok(compose.includes(port), `Caddy must publish ${port} for ACME and HTTPS`);
  }
});

