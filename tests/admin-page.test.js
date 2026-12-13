const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const page = require("../scripts/admin.js");
const i18n = require("../scripts/i18n.js");

/**
 * The admin page without a browser: `init` is driven through a fake DOM and a stubbed `fetch`, so
 * the gate, the overview cards and the moderation actions are asserted as the page renders them.
 */

function element(tag) {
  return {
    tagName: String(tag || "div").toUpperCase(),
    className: "",
    textContent: "",
    hidden: false,
    value: "",
    type: "",
    href: "",
    dataset: {},
    children: [],
    listeners: {},
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    },
    setAttribute() {},
    addEventListener(type, handler) {
      (this.listeners[type] = this.listeners[type] || []).push(handler);
    },
  };
}

const IDS = [
  "admin-gate", "admin-workspace", "admin-cards", "admin-runtime",
  "admin-users", "admin-users-status", "admin-events", "admin-events-status",
  "admin-errors", "admin-errors-status", "admin-password", "admin-password-value",
  "admin-search", "admin-search-input",
  "admin-details", "admin-details-title", "admin-details-status", "admin-details-body",
];

function fakeDoc() {
  const nodes = new Map();
  for (const id of IDS) {
    const node = element("div");
    if (id === "admin-gate" || id === "admin-workspace" || id === "admin-password" || id === "admin-details") node.hidden = true;
    if (id === "admin-search") node.tagName = "FORM";
    if (id === "admin-search-input") node.tagName = "INPUT";
    nodes.set(id, node);
  }
  return {
    documentElement: { lang: "en" },
    createElement: element,
    getElementById(id) {
      return nodes.get(id) || null;
    },
    nodes,
  };
}

async function flush() {
  for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

const OVERVIEW = {
  users: { total: 12, new24h: 1, new7d: 4, new30d: 9 },
  sessions: { active: 3, users: 2 },
  logins: { day: 5, week: 30 },
  games: { designs: 8, builds: 6, artifacts: 4, listings: 3, public: 2 },
  errors: { day: 1, recent: [{ id: "e1", route: "/api/x", status: 500, code: "unhandled", createdAt: 1 }] },
  runtime: { ok: true, status: 200, rooms: 2, connections: 3, uptimeMs: 1000 },
  generatedAt: 1,
};

const USERS = [
  { id: "u2", name: "Ada", email: "ada@example.com", role: "user", banned: false, createdAt: 1, designs: 2, listings: 1, publicGames: 1, lastSessionAt: 5 },
  { id: "u3", name: "Bad", email: "bad@example.com", role: "user", banned: true, createdAt: 2, designs: 0, listings: 0, publicGames: 0, lastSessionAt: null },
];

function server({ overviewStatus = 200, users = USERS, events = [], sessions = [], games = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const path = String(url);
    const method = options.method || "GET";
    calls.push({ url: path, method, body: options.body });
    const respond = (status, body) => ({ ok: status < 400, status, json: async () => body });

    if (path === "/api/admin/overview") {
      return respond(overviewStatus, overviewStatus === 200 ? OVERVIEW : { error: "forbidden" });
    }
    if (path === "/api/admin/sessions") return respond(200, { sessions });
    if (path === "/api/admin/games") return respond(200, { games });
    if (/\/reset-password$/.test(path)) return respond(200, { ok: true, password: "abc123" });
    if (/\/ban$/.test(path)) return respond(200, { ok: true });
    if (/\/unban$/.test(path)) return respond(200, { ok: true });
    if (/^\/api\/admin\/users\/[^/?]+$/.test(path) && method === "DELETE") return respond(200, { ok: true });
    if (path === "/api/admin/users" || path.startsWith("/api/admin/users?")) {
      return respond(200, { users, nextPage: null });
    }
    if (path.startsWith("/api/admin/events")) return respond(200, { events });
    return respond(404, { error: "not_found" });
  };
  return { fetchImpl, calls };
}

function findAll(node, predicate, out = []) {
  if (!node) return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children || []) findAll(child, predicate, out);
  return out;
}

test("a non-admin sees the gate and no workspace", async () => {
  const doc = fakeDoc();
  const { fetchImpl } = server({ overviewStatus: 403 });
  page.init(doc, { fetch: fetchImpl });
  await flush();

  assert.equal(doc.nodes.get("admin-gate").hidden, false);
  assert.equal(doc.nodes.get("admin-workspace").hidden, true);
});

test("the overview renders cards, the runtime line and errors", async () => {
  const doc = fakeDoc();
  const { fetchImpl } = server();
  page.init(doc, { fetch: fetchImpl });
  await flush();

  assert.equal(doc.nodes.get("admin-workspace").hidden, false);
  assert.equal(doc.nodes.get("admin-gate").hidden, true);

  const cards = doc.nodes.get("admin-cards");
  assert.equal(cards.children.length, 7);
  assert.equal(cards.children[0].children[0].textContent, "12");
  assert.equal(cards.children[1].children[0].textContent, "4");

  const runtime = doc.nodes.get("admin-runtime");
  assert.match(runtime.textContent, /2 rooms/);
  assert.match(runtime.textContent, /3 connections/);
  assert.equal(runtime.dataset.state, "ok");

  assert.equal(doc.nodes.get("admin-errors").children.length, 1);
  assert.equal(doc.nodes.get("admin-users").children.length, 2);
});

test("a search asks the API for the query", async () => {
  const doc = fakeDoc();
  const { fetchImpl, calls } = server();
  page.init(doc, { fetch: fetchImpl });
  await flush();

  doc.nodes.get("admin-search-input").value = "ada";
  doc.nodes.get("admin-search").listeners.submit[0]({ preventDefault() {} });
  await flush();

  assert.ok(calls.some((call) => call.url === "/api/admin/users?q=ada"), "the query reaches the API");
});

test("the cards are buttons that drill down to their details", async () => {
  const doc = fakeDoc();
  const { fetchImpl, calls } = server({
    sessions: [{ id: "s1", userId: "u2", name: "Ada", email: "ada@example.com", createdAt: 1000, expiresAt: 2000, userAgent: "Firefox" }],
    games: [{ id: "b1", status: "tested", createdAt: 5, designId: "d1", designTitle: "Slide", authorName: "Ada", authorEmail: "ada@example.com" }],
  });
  page.init(doc, { fetch: fetchImpl });
  await flush();

  const cards = doc.nodes.get("admin-cards").children;
  assert.equal(cards.length, 7);
  assert.equal(cards[0].tagName, "BUTTON", "a card is a real button, so it is keyboard reachable");

  cards[2].listeners.click[0]();
  await flush();
  assert.ok(calls.some((call) => call.url === "/api/admin/sessions"));
  assert.equal(doc.nodes.get("admin-details").hidden, false);
  assert.equal(doc.nodes.get("admin-details-title").textContent, "Active sessions");
  assert.match(doc.nodes.get("admin-details-body").children[0].children[0].textContent, /Ada/);
  assert.match(doc.nodes.get("admin-details-body").children[0].children[1].textContent, /Firefox/);

  cards[4].listeners.click[0]();
  await flush();
  assert.ok(calls.some((call) => call.url === "/api/admin/games"));
  assert.equal(doc.nodes.get("admin-details-title").textContent, "Recent builds");
  assert.match(doc.nodes.get("admin-details-body").children[0].children[0].textContent, /Slide/);

  cards[6].listeners.click[0]();
  await flush();
  assert.ok(calls.some((call) => call.url === "/api/admin/events?kind=error&limit=50"));
  assert.equal(doc.nodes.get("admin-errors").children[0].className, "profile-empty");
});

test("the new-users card asks for the last week", async () => {
  const doc = fakeDoc();
  const { fetchImpl, calls } = server();
  page.init(doc, { fetch: fetchImpl });
  await flush();

  doc.nodes.get("admin-cards").children[1].listeners.click[0]();
  await flush();

  assert.ok(calls.some((call) => call.url === "/api/admin/users?days=7"));
});

test("ban and reset-password use the API and explain the outcome", async () => {
  const doc = fakeDoc();
  const { fetchImpl, calls } = server();
  page.init(doc, { fetch: fetchImpl, prompt: () => "spam" });
  await flush();

  const firstRow = doc.nodes.get("admin-users").children[0];
  const ban = findAll(firstRow, (node) => node.dataset.action === "ban")[0];
  assert.ok(ban, "a non-banned user offers Ban");
  ban.listeners.click[0]();
  await flush();

  const banCall = calls.find((call) => call.method === "POST" && call.url === "/api/admin/users/u2/ban");
  assert.ok(banCall);
  assert.equal(JSON.parse(banCall.body).reason, "spam");
  assert.equal(doc.nodes.get("admin-users-status").textContent, i18n.translate("en", "admin.note.banned"));

  const reset = findAll(doc.nodes.get("admin-users"), (node) => node.dataset.action === "reset")[0];
  reset.listeners.click[0]();
  await flush();

  assert.equal(doc.nodes.get("admin-password").hidden, false);
  assert.equal(doc.nodes.get("admin-password-value").textContent, "abc123");
  assert.equal(doc.nodes.get("admin-users-status").textContent, i18n.translate("en", "admin.note.password"));
});

test("a banned user offers unban", async () => {
  const doc = fakeDoc();
  const { fetchImpl, calls } = server();
  page.init(doc, { fetch: fetchImpl });
  await flush();

  const bannedRow = doc.nodes.get("admin-users").children[1];
  const unban = findAll(bannedRow, (node) => node.dataset.action === "unban")[0];
  assert.ok(unban, "a banned user offers Unban");
  unban.listeners.click[0]();
  await flush();

  assert.ok(calls.some((call) => call.method === "POST" && call.url === "/api/admin/users/u3/unban"));
});

test("the page actually starts the module (a missing init is a blank page)", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "admin/index.html"), "utf8");
  assert.match(
    html,
    /FyelanAdminPage\.init\(document,\s*window\)/,
    "admin/index.html must call FyelanAdminPage.init: the module only exposes it",
  );
});

