const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const page = require("../scripts/game-page.js");
const icons = require("../scripts/game-icons.js");
const i18n = require("../scripts/i18n.js");

/**
 * The public game page (`/g/` and `/g/<slug>`) without a browser: the pure half is asserted directly,
 * and `init` is driven through a minimal fake DOM and a stubbed `fetch`.
 */

function element(tag) {
  return {
    tagName: String(tag || "div").toUpperCase(),
    className: "",
    textContent: "",
    hidden: false,
    href: "",
    children: [],
    attributes: {},
    dataset: {},
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
  };
}

function fakeDoc() {
  const nodes = new Map();
  return {
    title: "",
    documentElement: { lang: "en" },
    createElement: element,
    getElementById(id) {
      return nodes.get(id) || null;
    },
    put(id) {
      const node = element("div");
      nodes.set(id, node);
      return node;
    },
  };
}

async function flush() {
  for (let index = 0; index < 6; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

test("a path names the index or one game", () => {
  assert.deepEqual(page.parsePath("/g/"), { index: true, slug: null });
  assert.deepEqual(page.parsePath("/g"), { index: true, slug: null });
  assert.deepEqual(page.parsePath("/g/my-game"), { index: false, slug: "my-game" });
  assert.deepEqual(page.parsePath("/play"), { index: true, slug: null });
});

test("the API URLs are bounded and encoded", () => {
  assert.equal(page.listUrl(), "/api/games?limit=24");
  assert.equal(page.listUrl(100), "/api/games?limit=50");
  assert.equal(page.listUrl("nope"), "/api/games?limit=24");
  assert.equal(page.listingUrl("a b"), "/api/games/a%20b");
  assert.equal(page.sourceUrl("my-game"), "/api/games/my-game/source");
});

test("an author line falls back to a player when the name is missing", () => {
  const translate = (key) => i18n.translate("en", key);
  assert.equal(page.authorLine(translate, { author: { name: "Joe" } }), "by Joe");
  assert.equal(page.authorLine(translate, {}), "by a player");
});

test("a mechanic maps to one glyph, with a fallback", () => {
  assert.equal(icons.glyph("klotski"), "🧩");
  assert.equal(icons.glyph("SNAKE"), "🐍");
  assert.equal(icons.glyph("no-such-mechanic"), icons.FALLBACK);
});

test("the index renders public cards with the author and a play link", async () => {
  const doc = fakeDoc();
  const holder = doc.put("game-page-root");
  const status = doc.put("game-page-status");
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      games: [{ slug: "a", title: "Game A", summary: "S", icon: "klotski", author: { name: "Joe" } }],
    }),
  });
  try {
    page.init(doc, { location: { pathname: "/g/" }, FyelanI18n: i18n });
    await flush();
  } finally {
    globalThis.fetch = original;
  }

  assert.equal(holder.children.length, 1);
  const grid = holder.children[0];
  assert.equal(grid.className, "cards-3");
  assert.equal(grid.children.length, 1);
  const card = grid.children[0];
  const copy = card.children.map((node) => node.textContent).join(" | ");
  assert.match(copy, /Game A/);
  assert.match(copy, /by Joe/);
  assert.equal(card.children[4].href, "/g/a");
  assert.equal(status.textContent, "");
});

test("the detail page mounts the public source in the shared frame", async () => {
  const doc = fakeDoc();
  doc.put("game-page-root");
  doc.put("game-page-status");
  const indexHead = doc.put("game-index-head");
  const detailHead = doc.put("game-detail-head");
  const title = doc.put("game-detail-title");
  const author = doc.put("game-detail-author");
  const summary = doc.put("game-detail-summary");

  const started = [];
  const frameStub = {
    labels: () => ({ restart: "R" }),
    create: () => ({ frame: element("iframe"), start: (source) => started.push(source) }),
  };
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.endsWith("/source")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ game: {}, source: { engineSource: "export function mount() {}" } }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ game: { slug: "a", title: "Game A", summary: "S", author: { name: "Joe" } } }),
    };
  };
  try {
    page.init(doc, { location: { pathname: "/g/a" }, FyelanI18n: i18n, FyelanGameFrame: frameStub });
    await flush();
  } finally {
    globalThis.fetch = original;
  }

  assert.equal(started[0], "export function mount() {}");
  assert.equal(title.textContent, "Game A");
  assert.equal(author.textContent, "by Joe");
  assert.equal(summary.textContent, "S");
  assert.equal(detailHead.hidden, false);
  assert.equal(indexHead.hidden, true);
  assert.match(doc.title, /Game A/);
});

test("a private or missing game shows the not-found block", async () => {
  const doc = fakeDoc();
  const holder = doc.put("game-page-root");
  doc.put("game-page-status");
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({ error: "not_found" }) });
  try {
    page.init(doc, { location: { pathname: "/g/secret" }, FyelanI18n: i18n });
    await flush();
  } finally {
    globalThis.fetch = original;
  }

  assert.equal(holder.children.length, 1);
  assert.equal(holder.children[0].className, "game-page-not-found");
  assert.equal(holder.children[0].children[1].textContent, i18n.translate("en", "g.notFound.lead"));
});

test("the page actually starts the module (a missing init is a blank page)", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "g/index.html"), "utf8");
  assert.match(
    html,
    /FyelanGamePage\.init\(document,\s*window\)/,
    "g/index.html must call FyelanGamePage.init: the module only exposes it",
  );
});
