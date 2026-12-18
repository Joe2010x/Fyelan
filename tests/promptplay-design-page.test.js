/**
 * The design page as a page: a minimal fake DOM loads scripts/promptplay-design.js in a VM context
 * (the repo has no jsdom) and drives it through a real conversation. This is the test that would
 * have caught the `win is not defined` regression: the module tests all passed while the page was
 * broken on load.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const schema = require("../promptplay/schema.js");
const persona = require("../promptplay/persona.js");
const fields = require("../promptplay/fields.js");
const safety = require("../promptplay/safety.js");
const phrases = require("../promptplay/phrases.js");
const knowledge = require("../promptplay/knowledge.js");
const loop = require("../promptplay/loop.js");
const ledgerModule = require("../promptplay/ledger.js");
const llm = require("../promptplay/llm.js");
const codeview = require("../promptplay/codeview.js");
const generate = require("../promptplay/generate.js");
const i18n = require("../scripts/i18n.js");

const SOURCE = fs.readFileSync(path.join(__dirname, "../scripts/promptplay-design.js"), "utf8");

/** The fake compile endpoint's source: real enough to list, never executed by the fake DOM. */
const COMPILED_SOURCE = [
  "// fixture engine compiled by the fake endpoint",
  "export const manifest = { name: \"Compiled fixture\" };",
  "export function createState() { return {}; }",
  "export function start(state) { return state; }",
  "export function tap(state, x, y) { return state; }",
  "export function step(state, dt) { return state; }",
  "export function mount() { return { stop() {} }; }",
  "",
].join("\n");

function element(tag) {
  const node = {
    tagName: String(tag || "div").toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    innerHTML: "",
    disabled: false,
    hidden: false,
    value: "",
    dataset: {},
    style: {},
    children: [],
    attributes: {},
    listeners: {},
    parentNode: null,
    addEventListener(type, handler) {
      (this.listeners[type] = this.listeners[type] || []).push(handler);
    },
    removeEventListener() {},
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    getAttribute(name) {
      return this.attributes[name];
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attributes, name);
    },
    append(...nodes) {
      for (const node of nodes) {
        node.parentNode = this;
        this.children.push(node);
      }
    },
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    },
    removeChild(node) {
      const index = this.children.indexOf(node);
      if (index !== -1) this.children.splice(index, 1);
      node.parentNode = null;
    },
    focus() {},
    click() {
      (this.listeners.click || []).slice().forEach((handler) => handler({ type: "click" }));
    },
    scrollIntoView() {},
    querySelectorAll() {
      return [];
    },
  };
  if (String(tag || "").toLowerCase() === "iframe") {
    node.messages = [];
    node.contentWindow = {
      postMessage(message) {
        node.messages.push(message);
      },
    };
  }
  return node;
}

function findById(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children || []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

function makeDocument() {
  const byId = new Map();
  const main = element("main");
  const documentElement = { lang: "en" };
  // The Studio shell (D54) exists in the real page. The fake document does not parse HTML, so seed
  // the containers the script mounts into: a mounted `#generated-play` must be findable under <main>.
  const chrome = element("div");
  chrome.id = "studio-shell";
  main.append(chrome);
  for (const id of [
    "studio-sidebar", "studio-sidebar-toggle", "studio-projects", "studio-projects-empty",
    "studio-search", "studio-new", "studio-ideas", "studio-ideas-section",
    "studio-title", "studio-title-edit", "studio-rename", "studio-save-state",
    "studio-build", "studio-build-empty",
    "studio-tab-preview", "studio-tab-design", "studio-tab-code",
    "studio-design-count", "studio-code-count",
    "studio-preview-pane", "studio-design-pane", "studio-code-pane",
    "studio-preview-empty", "studio-preview-body", "studio-code-empty", "studio-code-body",
    "studio-gate",
  ]) {
    const node = element("div");
    node.id = id;
    chrome.append(node);
  }
  // The chat input is a textarea in the real page. The behaviour depends on the tag (Enter sends,
  // Shift+Enter wraps), so seed it as one.
  const userInput = element("textarea");
  userInput.id = "user-input";
  chrome.append(userInput);
  return {
    main,
    byId,
    dom: {
      documentElement,
      getElementById(id) {
        // An element the page created and appended is the real one (the engine's surface/score/
        // restart). The lazily-created map stands in for the static HTML the fake document lacks.
        const found = findById(main, id);
        if (found) {
          byId.set(id, found);
          return found;
        }
        if (!byId.has(id)) {
          const node = element("div");
          node.id = id;
          byId.set(id, node);
        }
        return byId.get(id);
      },
      querySelector(selector) {
        return selector === "main" ? main : null;
      },
      querySelectorAll() {
        return [];
      },
      createElement(tag) {
        return element(tag);
      },
    },
  };
}

function respond(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** Boot the real page script with the real modules and a fake DOM; the probe is a configurable fetch. */
function boot({
  probeStatus = 200,
  probeBody = { available: false, reason: "no_key" },
  restoreDesign = null,
  restoreStatus = 200,
  saveStatus = 200,
  deleteStatus = 200,
  buildStatus = 200,
  buildBody = { buildId: "b".repeat(64), status: "tested", specHash: "s".repeat(64), report: { ok: true } },
  artifactStatus = 200,
  artifactBody = { artifactId: "a".repeat(64), buildId: "b".repeat(64) },
  compileStatus = 200,
  compileBody = null,
  compileTrace = null,
  compileStream = null,
  refineStatus = 200,
  refineBody = null,
  projectApi = null,
  projectStatus = 200,
} = {}) {
  const { dom, byId, main } = makeDocument();
  const observers = [];
  const warns = [];
  const calls = [];
  const logs = [];

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {}
    fire() {
      this.callback([], this);
    }
  }

  const context = {
    console: { warn: (...args) => warns.push(args.join(" ")), log: (...args) => logs.push(args), error: () => {} },
    document: dom,
    // The page decodes NDJSON chunks with TextDecoder; the fake stream already hands over strings.
    TextDecoder: class { decode(value) { return typeof value === "string" ? value : String(value); } },
    Math,
    JSON,
    setTimeout,
    clearTimeout,
    MutationObserver: FakeMutationObserver,
    // One frame only: enough for a falling engine to spawn and paint, without an endless loop.
    requestAnimationFrame: (() => {
      let frames = 0;
      return (callback) => {
        frames += 1;
        if (frames === 1) setTimeout(callback, 0);
        return frames;
      };
    })(),
    fetch: async (url, init) => {
      calls.push({ url: String(url), init: init || {} });
      // The Studio (D54): an in-memory project collection when the test asks for one. Without it the
      // endpoint is a 404, exactly like an older deployment — the page then uses the draft endpoint.
      if (String(url) === "/api/auth/get-session") return respond(200, { user: { id: "u-1" } });
      if (String(url).startsWith("/api/designs")) {
        if (projectStatus !== 200) return respond(projectStatus, { error: "unauthenticated" });
        if (!projectApi || !Array.isArray(projectApi.projects)) return respond(404, {});
        const designId = String(url).split("?")[0].replace("/api/designs/", "");
        const method = (init && init.method) || "GET";
        if (designId === "/api/designs" || designId === "") {
          if (method === "POST") {
            const design = {
              id: `p-new-${projectApi.projects.length + 1}`,
              title: null,
              mechanic: null,
              spec: schema.emptyDesign(),
              ledger: { fields: {} },
              phase: "wait",
              language: "en",
              notes: [],
              parentArtifactId: null,
              updatedAt: Date.now(),
              latestBuildId: null,
              latestBuildStatus: null,
            };
            projectApi.projects.push(design);
            return respond(200, { design });
          }
          return respond(200, {
            designs: projectApi.projects.map((design) => ({
              id: design.id,
              title: design.title,
              mechanic: design.mechanic,
              phase: design.phase,
              updatedAt: design.updatedAt,
              latestBuildId: design.latestBuildId || null,
              latestBuildStatus: design.latestBuildStatus || null,
            })),
          });
        }
        const index = projectApi.projects.findIndex((design) => design.id === designId);
        if (index === -1) return respond(404, { error: "not_found" });
        if (method === "PUT") {
          const body = init && init.body ? JSON.parse(init.body) : {};
          Object.assign(projectApi.projects[index], body, { updatedAt: Date.now() });
          return respond(200, { ok: true, updatedAt: Date.now() });
        }
        if (method === "DELETE") {
          projectApi.projects.splice(index, 1);
          return respond(200, { ok: true });
        }
        return respond(200, { design: projectApi.projects[index] });
      }
      if (String(url).startsWith("/api/builds?designId=")) {
        // The build history (D57): `&all=1` lists every build of the project.
        if (/[?&]all=1/.test(String(url))) {
          return respond(200, { builds: (projectApi && projectApi.history) || [] });
        }
        const designId = String(url).split("designId=")[1];
        const build = projectApi && projectApi.builds ? projectApi.builds[designId] : null;
        return build ? respond(200, build) : respond(404, { error: "not_found" });
      }
      if (/^\/api\/builds\/[^/?]+\/trace$/.test(String(url))) {
        const buildId = String(url).split("/")[3];
        const trace = projectApi && projectApi.traces ? projectApi.traces[buildId] : null;
        return trace ? respond(200, trace) : respond(404, { error: "not_found" });
      }
      if (String(url) === "/api/design/llm") return respond(probeStatus, probeBody);
      if (String(url) === "/api/design/session") {
        // The draft endpoint (D38): PUT saves, GET restores. The page must treat both failures and
        // "nothing saved" the same way — stay usable.
        if ((init && init.method) === "PUT") {
          return saveStatus === 200 ? respond(200, { ok: true }) : respond(saveStatus, { error: "storage_failed" });
        }
        if ((init && init.method) === "DELETE") {
          return deleteStatus === 200 ? respond(200, { ok: true }) : respond(deleteStatus, { error: "storage_failed" });
        }
        return respond(restoreStatus, restoreStatus === 200 ? { design: restoreDesign } : { error: "storage_failed" });
      }
      if (String(url) === "/api/design/generate") {
        // Mirror the real endpoint: the same deterministic generator, returning the data only.
        const spec = init && init.body ? JSON.parse(init.body).spec : null;
        const local = generate.generatePackage(spec);
        return local.ok
          ? respond(200, { ok: true, kind: local.kind, manifest: local.package.manifest, ui: local.package.ui })
          : respond(422, { ok: false, reason: local.reason });
      }
      if (String(url) === "/api/design/compile") {
        const parsed = init && init.body ? JSON.parse(init.body) : {};
        const spec = parsed.spec;
        const isRefine = Boolean(parsed.base);
        if (isRefine && refineStatus !== 200) {
          return respond(refineStatus, refineBody || {
            error: "compile_failed",
            errors: ["the refinement did not pass the contract"],
            attempts: [],
          });
        }
        if (!isRefine && compileStatus !== 200) {
          return respond(compileStatus, compileBody || {
            error: "compile_failed",
            errors: ["missing function mount()"],
            attempts: [{ attempt: 1, error: "missing function mount()" }],
          });
        }
        if (isRefine && refineBody) return respond(refineStatus, refineBody);
        const resultBody = compileBody || {
          ok: true,
          buildId: (isRefine ? "d" : "c").repeat(64),
          status: "tested",
          engineSource: isRefine
            ? `${COMPILED_SOURCE}\n// refined: ${String(parsed.instruction || "").slice(0, 40)}`
            : COMPILED_SOURCE,
          manifest: generate.buildManifest(spec),
          ui: generate.buildUi(spec),
          report: {
            ok: true,
            engineKind: "compiled",
            replay: { script: "compiled-v1", hash: "h".repeat(64) },
            compile: { parentBuildId: isRefine && parsed.base ? parsed.base.buildId : null },
          },
          hash: "h".repeat(64),
          ...(compileTrace ? { trace: compileTrace } : {}),
        };
        // D58: an NDJSON stage stream. The fake returns string chunks; the page's TextDecoder is a
        // passthrough in the vm context, so the lines parse exactly as a browser would read them.
        if (Array.isArray(compileStream)) {
          const lines = compileStream.map((event) => `${JSON.stringify(event)}\n`);
          lines.push(`${JSON.stringify({ stage: "result", status: 200, body: resultBody })}\n`);
          let index = 0;
          return {
            ok: true,
            status: 200,
            body: {
              getReader: () => ({
                async read() {
                  if (index >= lines.length) return { value: undefined, done: true };
                  const value = lines[index];
                  index += 1;
                  return { value, done: false };
                },
              }),
            },
            json: async () => ({}),
          };
        }
        return respond(200, resultBody);
      }
      if (String(url) === "/api/builds") return respond(buildStatus, buildBody);
      if (String(url) === "/api/artifacts") return respond(artifactStatus, artifactBody);
      if (String(url) === "/api/games") {
        return respond(200, { game: { slug: "my-game", visibility: "private", title: "My Game" } });
      }
      return respond(404, {});
    },
  };
  const winListeners = {};
  context.addEventListener = (type, handler) => {
    (winListeners[type] = winListeners[type] || []).push(handler);
  };
  context.removeEventListener = (type, handler) => {
    const list = winListeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  };
  context.dispatchMessage = (data, source) => {
    (winListeners.message || []).slice().forEach((handler) => handler({ data, source }));
  };
  context.window = context;
  context.globalThis = context;
  context.FyelanPromptPlaySchema = schema;
  context.FyelanPromptPlayPersona = persona;
  context.FyelanPromptPlayFields = fields;
  context.FyelanPromptPlaySafety = safety;
  context.FyelanPromptPlayPhrases = phrases;
  context.FyelanPromptPlayKnowledge = knowledge;
  context.FyelanPromptPlayBrief = require("../promptplay/brief.js");
  context.FyelanPromptPlayLedger = ledgerModule;
  context.FyelanPromptPlayDecisions = require("../promptplay/decisions.js");
  context.FyelanPromptPlayPlanner = require("../promptplay/planner.js");
  context.FyelanPromptPlayReview = require("../promptplay/review.js");
  context.FyelanPromptPlayLoop = loop;
  context.FyelanPromptPlayLlm = llm;
  context.FyelanPromptPlayGenerate = generate;
  context.FyelanPromptPlayCodeview = codeview;
  context.FyelanGameFrame = require("../scripts/game-frame.js");
  // D62: the real Studio HTML loads /promptplay/uikit.js before game-frame.js; the frame helper
  // serializes its factory into the init message so mount(doc, win, labels, ui) receives the kit.
  context.FyelanPromptPlayUI = require("../promptplay/uikit.js");
  context.FyelanI18n = i18n;

  vm.createContext(context);
  vm.runInContext(SOURCE, context, { filename: "promptplay-design.js" });
  return { context, dom, byId, main, observers, warns, calls, logs };
}

async function flush() {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function chatTexts(page) {
  return page.byId.get("chat-log").children.map((node) => node.textContent);
}

/** All text under a fake-DOM node (its textContent does not aggregate children like the real DOM). */
function nodeText(node) {
  if (!node) return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  return [own, ...(node.children || []).map(nodeText)].filter((part) => part !== "").join(" ");
}

/** Every descendant matching a predicate (the fake DOM has no real querySelectorAll). */
function findAll(node, predicate, out = []) {
  if (!node) return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children || []) findAll(child, predicate, out);
  return out;
}

/**
 * The confirm gate since D45: the confirm button is the self-check. A preset-filled design is green
 * but still the agent's suggestion, so the first press reports those decisions and the second press
 * — on the same design — keeps them and builds.
 */
async function confirmTwice(page) {
  const confirm = page.byId.get("confirm");
  assert.equal(confirm.disabled, false, "a filled checklist can be self-checked");
  confirm.click();
  await flush();
  confirm.click();
  await flush();
}

test("the design page boots without crashing: greeting, checklist and a gated confirm", async () => {
  const page = boot();
  await flush();
  assert.deepEqual(page.warns, [], "init must not throw or warn");
  const texts = chatTexts(page);
  assert.equal(texts.length, 1);
  assert.match(texts[0], /Spark/);
  assert.equal(page.byId.get("roadmap").children.length, 16);
  assert.equal(page.byId.get("confirm").disabled, true);
  assert.match(page.byId.get("confirm").title, /13/, "the disabled button says how many parts are undecided");
  assert.match(page.byId.get("roadmap-progress").textContent, /^3\/16 /);
  assert.equal(page.calls.filter((call) => call.url === "/api/design/llm").length, 1, "the probe is asked once");
  assert.equal(page.byId.get("design-mode").dataset.mode, "local");
  assert.match(page.byId.get("design-mode").textContent, /no model key/i);
});

test("the page shows whether it is on the live model or the local fallback", async () => {
  const live = boot({ probeBody: { available: true, reason: "ok" } });
  await flush();
  assert.equal(live.byId.get("design-mode").dataset.mode, "live");
  assert.match(live.byId.get("design-mode").textContent, /Online model/);

  const guest = boot({ probeStatus: 401, probeBody: { error: "unauthenticated" } });
  await flush();
  assert.equal(guest.byId.get("design-mode").dataset.mode, "local");
  assert.match(guest.byId.get("design-mode").textContent, /sign in/i);
});

test("a bug report gets a guiding reply, not a field value", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "移动有bug";
  page.byId.get("send").click();
  await flush();

  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /操作、规则还是目标/.test(text)), texts.join(" | "));
  assert.equal(texts.some((text) => /记下了——名称/.test(text)), false, "a bug report is not a name");
  assert.match(page.byId.get("roadmap-progress").textContent, /^3\/16 /);
});

test("a Chinese message fills a whole classic-game preset in one turn, in Chinese", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "你知道华容道吗？我想做一个这样的游戏";
  page.byId.get("send").click();
  await flush();

  const texts = chatTexts(page);
  assert.ok(texts.includes("你知道华容道吗？我想做一个这样的游戏"), "the user line is echoed");
  assert.ok(
    texts.some((text) => /华容道/.test(text) && /4×5|滑/.test(text)),
    `the answer explains the game, not just the next field: ${texts.join(" | ")}`,
  );
  assert.ok(texts.some((text) => /确认/.test(text)), `the all-green review offer is spoken in Chinese: ${texts.join(" | ")}`);
  assert.match(page.byId.get("roadmap-progress").textContent, /^16\/16 /);
  // A preset is the catalogue's decision, not the user's (D37). The checklist is complete, and the
  // confirm button is the self-check (D45): pressing it reports the five suggestions instead of
  // silently building them — there is no separate "accept" button any more.
  assert.equal(page.byId.get("confirm").disabled, false);
  assert.equal(page.byId.get("accept-proposals"), undefined, "proposals have no outside button");
});

test("a user message is a right-aligned bubble, distinct from Spark's", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "make a snake game";
  page.byId.get("send").click();
  await flush();

  const lines = page.byId.get("chat-log").children;
  const user = lines.find((node) => node.textContent === "make a snake game");
  assert.ok(user, "the user line is echoed into the log");
  assert.match(user.className, /chat-user/, "the user's own words get their own bubble");
  assert.doesNotMatch(user.className, /chat-spark/, "a user line is never rendered as Spark's");
  assert.ok(
    lines.some((node) => /chat-spark/.test(node.className) && node.textContent !== "make a snake game"),
    "Spark's replies keep their own bubble",
  );
});

test("a design stuck on 'can this be built?' says why and offers the repair", async () => {
  // A sound choice the checklist accepts but the MVP cannot ship: every field is green except
  // feasibility, which is the reported 15/16 dead end (D45).
  const spec = schema.sampleDesign();
  spec.presentation.intro.sound = "custom";
  spec.presentation.outro.sound = "custom";
  const page = boot({ restoreDesign: { spec, ledger: { fields: {} }, phase: "wait", language: "en" } });
  await flush();

  assert.match(page.byId.get("roadmap-progress").textContent, /^15\/16 /);
  const confirm = page.byId.get("confirm");
  assert.equal(confirm.disabled, false, "no field is undecided, so the self-check is offered");

  confirm.click();
  await flush();
  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /Custom sound/.test(text)), `the chat says why: ${texts.join(" | ")}`);
  assert.equal(
    page.calls.filter((call) => call.url === "/api/design/compile").length,
    0,
    "an unbuildable design is not compiled",
  );

  // The repair is a button in the chat: clicking it is the user's own decision.
  const line = page.byId.get("chat-log").children.find((node) => /Custom sound/.test(node.textContent));
  const repair = line.children.find((node) => /default sound/i.test(node.textContent));
  assert.ok(repair, "the blocker comes with its fix");
  repair.click();
  await flush();
  assert.match(page.byId.get("roadmap-progress").textContent, /^16\/16 /);
  assert.equal(page.byId.get("design-review").hidden, true, "the finding is gone after the repair");
});


test("a yellow blocker opens its row editor instead of overwriting the user's words", async () => {
  // One half of the win condition is missing: a yellow blocker, not a missing field. Spark must not
  // replace the sentence the user already wrote with a default — it opens the row.
  const spec = schema.sampleDesign();
  spec.rules.lose = "";
  spec.rules.goal = { kind: "collect", target: 5, perLevel: 5, levels: 1 };
  const page = boot({ restoreDesign: { spec, ledger: { fields: {} }, phase: "wait", language: "en" } });
  await flush();

  assert.match(page.byId.get("roadmap-progress").textContent, /^15\/16 /);
  page.byId.get("confirm").click();
  await flush();

  const line = page.byId.get("chat-log").children.find((node) => /lose condition/.test(node.textContent));
  assert.ok(line, `the chat names the blocker: ${chatTexts(page).join(" | ")}`);
  const edit = line.children[0];
  assert.match(edit.textContent, /Edit/, "the blocker's action is the editor, not a default");
  edit.click();
  await flush();

  const row = page.byId.get("roadmap").children[7]; // win & lose
  assert.equal(row.children[0].tagName, "TEXTAREA", "the sentence is a wrapping editor");
  assert.ok(
    row.children.some((node) => /roadmap-goal/.test(node.className || "")),
    "the goal numbers are edited beside the sentence",
  );
});


test("switching the page language re-words the greeting and the local lines", async () => {


  const page = boot();
  await flush();
  page.byId.get("user-input").value = "make a snake game";
  page.byId.get("send").click();
  await flush();

  page.dom.documentElement.lang = "zh-CN";
  page.observers.forEach((observer) => observer.fire());

  const texts = chatTexts(page);
  assert.match(texts[0], /欢迎/, "the greeting carries an i18n key and is re-rendered");
  assert.ok(texts.some((text) => /确认一下/.test(text)), "the stub's review offer is re-worded in Chinese");
  assert.ok(texts.includes("make a snake game"), "the user's own words are never rewritten");
  const firstRow = page.byId.get("roadmap").children[0];
  assert.equal(firstRow.children[0].textContent, "名称", "the checklist labels follow the language");
});

test("a guest is told to sign in, and can still design locally", async () => {
  const page = boot({ probeStatus: 401, probeBody: { error: "unauthenticated" } });
  await flush();
  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /Sign in/.test(text)), texts.join(" | "));
  assert.equal(page.byId.get("roadmap").children.length, 16);
});

test("Spark decides applies a default to the first remaining field", async () => {
  const page = boot();
  await flush();
  page.byId.get("spark-decides").click();
  await flush();
  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /default/i.test(text)), texts.join(" | "));
  assert.match(page.byId.get("roadmap-progress").textContent, /^4\/16 /);
});

test("asking whether it knows a game answers first, then a yes fills the preset", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "你知道华容道吗？";
  page.byId.get("send").click();
  await flush();

  let texts = chatTexts(page);
  assert.ok(texts.some((text) => /华容道/.test(text) && /要做一个/.test(text)), texts.join(" | "));
  assert.match(page.byId.get("roadmap-progress").textContent, /^3\/16 /, "nothing is filled before the user agrees");
  assert.equal(page.byId.get("confirm").disabled, true);

  // The user agrees: the pending game is filled in one turn.
  page.byId.get("user-input").value = "要";
  page.byId.get("send").click();
  await flush();
  texts = chatTexts(page);
  assert.ok(texts.some((text) => /填了 14 项/.test(text)), texts.join(" | "));
  assert.match(page.byId.get("roadmap-progress").textContent, /^16\/16 /);
});

test("a general game question lists what it knows instead of filling the name", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "知道什么游戏";
  page.byId.get("send").click();
  await flush();

  const texts = chatTexts(page);
  assert.ok(
    texts.some((text) => /华容道/.test(text) && /你想做哪一个/.test(text)),
    `the answer lists the games: ${texts.join(" | ")}`,
  );
  assert.equal(texts.some((text) => /记下了——名称/.test(text)), false, "a question is not a name");
  assert.equal(texts.some((text) => /我们来定一下概念/.test(text)), false, "no nudge after an answer");
  assert.match(page.byId.get("roadmap-progress").textContent, /^3\/16 /, "nothing is filled");
});

test("a confirmed design compiles and mounts the model engine in a sandboxed frame", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();

  const confirm = page.byId.get("confirm");
  assert.equal(confirm.disabled, false, "a preset-filled design can be self-checked");
  await confirmTwice(page);

  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /Design confirmed/.test(text)), texts.join(" | "));
  assert.ok(texts.some((text) => /Compiled 华容道/.test(text)), texts.join(" | "));
  assert.equal(page.calls.filter((call) => call.url === "/api/design/compile").length, 1);
  assert.equal(
    page.calls.filter((call) => call.url === "/api/design/generate").length,
    0,
    "there is no local baseline path",
  );

  const section = findById(page.main, "generated-play");
  assert.ok(section, "the play area is mounted");
  const frame = page.dom.getElementById("generated-frame");
  assert.ok(frame, "the sandboxed frame is mounted");
  assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
  assert.match(frame.getAttribute("srcdoc"), /Content-Security-Policy/);
  assert.match(frame.getAttribute("srcdoc"), /id="game-surface"/);

  frame.listeners.load[0]();
  assert.equal(frame.messages.length, 1, "the frame receives the compiled source");
  assert.equal(frame.messages[0].type, "init");
  assert.equal(frame.messages[0].source, COMPILED_SOURCE);
  assert.match(frame.messages[0].kit, /^export default \(/, "the frame init carries the ui kit (D62)");
  assert.match(frame.messages[0].kit, /difficultyBar/);

  page.context.dispatchMessage({ type: "ready" }, frame.contentWindow);
  assert.match(page.dom.getElementById("generated-status").textContent, /Compiled and running/);
});

test("a failed compile mounts nothing and is never replaced by a baseline", async () => {
  const page = boot({
    compileStatus: 422,
    compileBody: {
      error: "compile_failed",
      errors: ["missing function mount()"],
      attempts: [{ attempt: 1, error: "missing function mount()" }],
    },
  });
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /couldn't compile this design/.test(text)), texts.join(" | "));
  assert.ok(texts.some((text) => /missing function mount\(\)/.test(text)), texts.join(" | "));
  assert.equal(Boolean(findById(page.main, "generated-play")), false);
  assert.equal(page.calls.filter((call) => call.url === "/api/design/compile").length, 1);
  assert.equal(page.calls.filter((call) => call.url === "/api/design/generate").length, 0);
});

test("a failed compile names the error code and de-duplicates the reasons (D61)", async () => {
  const same = "replay: place(state, 1) threw: Cannot read properties of null (reading 'slice') (engine line 12: \"x\")";
  const page = boot({
    compileStatus: 422,
    compileBody: {
      error: "compile_failed",
      code: "replay_failed",
      errors: [same, same, "another reason"],
      attempts: [{ attempt: 1, code: "replay_failed" }],
    },
  });
  await flush();
  page.byId.get("user-input").value = "做一个数独";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  const texts = chatTexts(page);
  const line = texts.find((text) => /couldn't compile this design/.test(text));
  assert.ok(line, texts.join(" | "));
  assert.match(line, /code: replay_failed/, "the failure code is shown to the user");
  assert.match(line, /another reason/);
  assert.equal(line.split("Cannot read properties of null").length - 1, 1, "the same reason is shown once");
  const failed = page.logs.find(([label]) => label === "[promptplay] compile-failed");
  assert.ok(failed, "the failure is traced");
  assert.equal(failed[1].code, "replay_failed");
  assert.equal(failed[1].attempts[0].code, "replay_failed");
});

test("a novel mechanic is compiled, not switched to a hand-written engine", async () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "roguelike";
  const page = boot({ restoreDesign: { spec, ledger: { fields: {} }, phase: "wait", language: "en" } });
  await flush();
  await confirmTwice(page);

  assert.equal(page.calls.filter((call) => call.url === "/api/design/compile").length, 1);
  const frame = page.dom.getElementById("generated-frame");
  assert.ok(frame, "the compiled frame is mounted");
  frame.listeners.load[0]();
  assert.equal(frame.messages[0].source, COMPILED_SOURCE);
  assert.doesNotMatch(nodeText(page.dom.getElementById("generated-code")), /generated tap engine/);
});

test("a Sudoku design is compiled from the spec, not selected by mechanicKind", async () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "grid-deduction";
  const page = boot({ restoreDesign: { spec, ledger: { fields: {} }, phase: "wait", language: "en" } });
  await flush();
  await confirmTwice(page);

  assert.equal(page.calls.filter((call) => call.url === "/api/design/compile").length, 1);
  const frame = page.dom.getElementById("generated-frame");
  frame.listeners.load[0]();
  assert.equal(frame.messages[0].source, COMPILED_SOURCE);
  assert.match(nodeText(page.dom.getElementById("generated-code")), /fixture engine compiled/);
  assert.doesNotMatch(nodeText(page.dom.getElementById("generated-code")), /generated sudoku engine/);
});

test("the code panel lists the compiled engine source", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  const panel = page.dom.getElementById("generated-code");
  assert.ok(panel, `the code panel sits under the game: ${JSON.stringify(page.logs.map((entry) => entry[0]))}`);
  const text = nodeText(panel);
  assert.match(text, /fixture engine compiled by the fake endpoint/);
  assert.doesNotMatch(text, /generated tap engine/, "no template engine listing");
  const lineNumbers = findAll(panel, (node) => /code-line-no/.test(node.className || ""));
  assert.ok(lineNumbers.length >= 3, `the listing has lines: ${lineNumbers.length}`);
});

test("a note on a line is saved with the draft and exported in the review report", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  let panel = page.dom.getElementById("generated-code");
  const firstLine = findAll(panel, (node) => /code-line-no/.test(node.className || "") && node.textContent === "1")[0];
  assert.ok(firstLine, "line 1 has a note button");
  firstLine.click();
  await flush();

  panel = page.dom.getElementById("generated-code");
  const editor = findAll(panel, (node) => node.tagName === "TEXTAREA" && /code-note-input/.test(node.className))[0];
  assert.ok(editor, "clicking a line opens its note editor");
  editor.value = "A piece must keep moving after it slides.";
  const save = findAll(panel, (node) => node.textContent === "Save")[0];
  assert.ok(save, "the note can be saved");
  save.click();
  await flush();

  panel = page.dom.getElementById("generated-code");
  assert.match(nodeText(panel), /Review notes \(1\)/);
  assert.match(nodeText(panel), /A piece must keep moving after it slides\./);
  const traced = page.logs.find(([label]) => label === "[promptplay] code-note");
  assert.ok(traced, "the PoC trace records the note");
  assert.equal(traced[1].notes.length, 1);

  // The report is the artifact a maintainer receives: every note with its anchor and snippet.
  const reportBtn = findAll(panel, (node) => /Build the review report/.test(node.textContent))[0];
  assert.ok(reportBtn, "the report button is there");
  reportBtn.click();
  await flush();
  const report = findAll(panel, (node) => /code-report-out/.test(node.className))[0];
  assert.match(report.value, /generated code review/);
  assert.match(report.value, /A piece must keep moving after it slides\./);
  assert.match(report.value, /engine\.js:1/);

  // The note is part of the draft the page saves next (debounced, so let it land).
  await new Promise((resolve) => setTimeout(resolve, 700));
  await flush();
  const put = page.calls.filter((call) => call.url === "/api/design/session" && call.init.method === "PUT").pop();
  assert.ok(put, "the draft was saved");
  assert.equal(JSON.parse(put.init.body).notes[0].text, "A piece must keep moving after it slides.");

  // P3: the notes are not just a report; they can go back to the engine compiler.
  const refineNotes = findAll(panel, (node) => node.tagName === "BUTTON" && /Refine with these notes/.test(node.textContent))[0];
  assert.ok(refineNotes, "the notes can be sent to the compiler");
  refineNotes.click();
  await flush();
  const compileCalls = page.calls.filter((call) => call.url === "/api/design/compile");
  assert.equal(compileCalls.length, 2, "the refinement is a second compile");
  const sent = JSON.parse(compileCalls[1].init.body);
  assert.equal(sent.notes[0].text, "A piece must keep moving after it slides.");
  assert.match(sent.instruction, /Apply these code review notes/);
  const refinedFrame = page.dom.getElementById("generated-frame");
  refinedFrame.listeners.load[0]();
  assert.match(refinedFrame.messages[0].source, /refined/, "the frame receives the revised source");
});

test("a preset carries the game's conventions into the brief, and the build receives the brief (D55)", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "我想做数独";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  const compileCalls = page.calls.filter((call) => call.url === "/api/design/compile");
  assert.equal(compileCalls.length, 1, "the confirmed design compiled");
  const sent = JSON.parse(compileCalls[0].init.body);
  assert.ok(Array.isArray(sent.spec.brief.conventions), "the 3×3-box convention travelled in the spec");
  assert.ok(sent.spec.brief.conventions.some((line) => /3×3 宫/.test(line)), "in the user's language");
  assert.equal(sent.spec.brief.quotes[sent.spec.brief.quotes.length - 1].text, "我想做数独", "the user's own words are kept");
  assert.ok(Array.isArray(sent.transcript), "the legacy draft sends the conversation for the build");
  const userLine = sent.transcript.find((entry) => entry.role === "user");
  assert.equal(userLine.text, "我想做数独");
});

test("the brief's assumptions: one Confirm press reports them, the next keeps them and builds (D55)", async () => {
  // A complete design whose gate decisions are already the user's, plus one open assumption.
  const spec = schema.sampleDesign();
  spec.brief.assumptions = [{
    text: "2–4 players at a party", about: "audience", confidence: 0.6, basis: "user said party", confirmed: false,
  }];
  const confirmed = { state: "confirmed", source: "user" };
  const page = boot({
    restoreDesign: {
      spec,
      ledger: { fields: { concept: confirmed, mechanic: confirmed, winlose: confirmed, board: confirmed, difficulty: confirmed } },
      phase: "wait",
      language: "en",
    },
  });
  await flush();

  // A review finding names the open assumption, and nothing has been built yet.
  assert.equal(page.byId.get("design-review").hidden, false);
  assert.ok(nodeText(page.byId.get("design-review")).includes("assumption"));

  const confirm = page.byId.get("confirm");
  confirm.click();
  await flush();
  assert.ok(
    chatTexts(page).some((text) => /design brief are still open/.test(text)),
    `press 1 reports the brief: ${chatTexts(page).join(" | ")}`,
  );
  assert.ok(chatTexts(page).some((text) => /2–4 players at a party/.test(text)), "the assumption is named");
  assert.equal(page.calls.filter((call) => call.url === "/api/design/compile").length, 0, "nothing is built yet");

  confirm.click();
  await flush();
  const compileCalls = page.calls.filter((call) => call.url === "/api/design/compile");
  assert.equal(compileCalls.length, 1, "press 2 keeps the assumption and builds");
  const sent = JSON.parse(compileCalls[0].init.body);
  assert.equal(sent.spec.brief.assumptions[0].confirmed, true, "the user kept it — now it is confirmed");
  assert.equal(page.byId.get("design-review").hidden, true, "the finding is gone after the accept");
});

test("the build step's questions re-enter the design conversation, and no game is built (D55)", async () => {
  const page = boot({
    compileStatus: 409,
    compileBody: {
      error: "needs_clarification",
      reason: "not_understood",
      questions: [{ text: "How big should the cells be?", about: "brief.base.cell" }],
      conflicts: [],
      missing: [],
    },
  });
  await flush();
  page.byId.get("user-input").value = "我想做数独";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /stopped to check 1 thing/.test(text)), `the chat says the build stopped: ${texts.join(" | ")}`);
  assert.ok(texts.some((text) => /How big should the cells be\?/.test(text)), "the question is shown");
  assert.equal(page.logs.some(([label]) => label === "[promptplay] compiled"), false, "nothing was compiled or mounted");
  assert.equal(page.byId.get("studio-tab-design").attributes["aria-selected"], "true", "the Design tab opens");

  // The question is persisted in the brief (a remark + an open question, sourced to the build step).
  await new Promise((resolve) => setTimeout(resolve, 700));
  await flush();
  const put = page.calls.filter((call) => call.url === "/api/design/session" && call.init.method === "PUT").pop();
  assert.ok(put, "the draft was saved");
  const saved = JSON.parse(put.init.body);
  assert.equal(saved.spec.brief.remarks[0].source, "implementation");
  assert.equal(saved.spec.brief.remarks[0].text, "How big should the cells be?");
  assert.equal(saved.spec.brief.openQuestions[0].text, "How big should the cells be?");
});

test("'a bit smaller' from the user is a numeric brief.base change, and the next build carries it (D55)", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "我想做数独";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);
  assert.equal(page.calls.filter((call) => call.url === "/api/design/compile").length, 1);

  page.byId.get("user-input").value = "格子小一点";
  page.byId.get("send").click();
  await flush();
  assert.ok(chatTexts(page).some((text) => /36px → 31px/.test(text)), "the reply names the number change");

  // No proposals and no open brief items: one press builds again, with the override in the spec.
  page.byId.get("confirm").click();
  await flush();
  const compileCalls = page.calls.filter((call) => call.url === "/api/design/compile");
  assert.equal(compileCalls.length, 2);
  const sent = JSON.parse(compileCalls[1].init.body);
  assert.equal(sent.spec.brief.base.cell.px, 31);
  assert.equal(sent.spec.brief.base.surface.maxWidthPx, 324);
  // D57: regenerating a project that already has a build refines that build (source + parent), so
  // the compiler does not re-sample the same prompt and repeat the same defects.
  assert.equal(sent.base.source, COMPILED_SOURCE, "the previous build's source travels to the compiler");
  assert.equal(sent.base.buildId, "c".repeat(64), "the parent build is recorded");
});

test("the conversation transcript is saved with the draft and restored on reload (D55)", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "我想做数独";
  page.byId.get("send").click();
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 700));
  await flush();

  const put = page.calls.filter((call) => call.url === "/api/design/session" && call.init.method === "PUT").pop();
  assert.ok(put, "the draft was saved");
  const saved = JSON.parse(put.init.body);
  assert.ok(Array.isArray(saved.transcript) && saved.transcript.length >= 2);
  const userEntry = saved.transcript.find((entry) => entry.role === "user");
  assert.equal(userEntry.text, "我想做数独");
  assert.ok(saved.transcript.some((entry) => entry.role === "spark"), "the assistant's lines are kept too");

  // A reopened draft restores the conversation before the greeting.
  const restored = boot({
    restoreDesign: {
      spec: schema.emptyDesign(),
      ledger: { fields: {} },
      phase: "wait",
      language: "en",
      transcript: [{ role: "user", text: "做个数独" }, { role: "spark", text: "好，做多大？" }],
    },
  });
  await flush();
  const texts = chatTexts(restored);
  assert.ok(texts.includes("做个数独"), "the restored conversation is rendered");
  assert.ok(texts.includes("好，做多大？"));
  const lines = restored.byId.get("chat-log").children;
  const userLine = lines.find((node) => node.textContent === "做个数独");
  assert.match(userLine.className, /chat-user/, "a restored user line keeps its bubble");
});

test("publishing creates a listing for the compiled build, not a second build", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  const publish = page.dom.getElementById("publish-game");
  assert.ok(publish, "the play area offers a publish action");
  publish.click();
  assert.equal(page.dom.getElementById("publish-panel").hidden, false, "the panel opens");

  page.dom.getElementById("publish-title").value = "My Slide Puzzle";
  page.dom.getElementById("publish-submit").click();
  await flush();

  assert.equal(page.calls.some((call) => call.url === "/api/builds"), false, "the compiled build is reused");
  const listing = page.calls.find((call) => call.url === "/api/games");
  assert.ok(listing, "the compiled build is published as a listing");
  const sent = JSON.parse(listing.init.body);
  assert.equal(sent.buildId, "c".repeat(64));
  assert.equal(sent.title, "My Slide Puzzle");
  assert.equal(sent.visibility, "private", "private is the default");
  assert.match(page.dom.getElementById("publish-status").textContent, /privately/i);
});

test("a failed compile is not published, and a guest is told to sign in", async () => {
  const failed = boot({
    compileStatus: 422,
    compileBody: { error: "compile_failed", errors: ["missing function mount()"], attempts: [] },
  });
  await flush();
  failed.byId.get("user-input").value = "做一个华容道";
  failed.byId.get("send").click();
  await flush();
  await confirmTwice(failed);
  assert.equal(Boolean(findById(failed.main, "generated-play")), false);
  assert.equal(failed.calls.some((call) => call.url === "/api/games"), false, "nothing is published");

  const guest = boot({ compileStatus: 401, compileBody: { error: "unauthenticated" } });
  await flush();
  guest.byId.get("user-input").value = "做一个华容道";
  guest.byId.get("send").click();
  await flush();
  await confirmTwice(guest);
  assert.equal(Boolean(findById(guest.main, "generated-play")), false);
  assert.ok(
    chatTexts(guest).some((text) => /Sign in to compile/.test(text)),
    chatTexts(guest).join(" | "),
  );
  assert.equal(guest.calls.some((call) => call.url === "/api/artifacts"), false);
});

test("a bug report after a game can refine the engine and still open the code", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  // Sending a message goes back to editing (D30), which unmounts the game — the listing must survive.
  page.byId.get("user-input").value = "移动有bug";
  page.byId.get("send").click();
  await flush();

  const log = page.byId.get("chat-log");
  const refineLine = log.children.find((node) => /send this report to the engine compiler/.test(nodeText(node)));
  assert.ok(refineLine, `the bug report gets a refine path: ${chatTexts(page).join(" | ")}`);
  const refine = findAll(refineLine, (node) => node.tagName === "BUTTON" && /Refine the engine/.test(node.textContent))[0];
  assert.ok(refine, "the refine action is offered");
  refine.click();
  await flush();

  const compileCalls = page.calls.filter((call) => call.url === "/api/design/compile");
  assert.equal(compileCalls.length, 2, "the report goes back to the compiler");
  const sent = JSON.parse(compileCalls[1].init.body);
  assert.equal(sent.base.source, COMPILED_SOURCE);
  assert.equal(sent.instruction, "移动有bug");
  const frame = page.dom.getElementById("generated-frame");
  frame.listeners.load[0]();
  assert.match(frame.messages[0].source, /refined: 移动有bug/);
  assert.ok(chatTexts(page).some((text) => /Refined/.test(text)), chatTexts(page).join(" | "));

  // The listing is still reachable from the second action.
  const openLine = log.children.find((node) => /or you can open the code/.test(nodeText(node)));
  assert.ok(openLine, "the open-code hint is still offered");
  const open = findAll(openLine, (node) => node.tagName === "BUTTON" && /Open the generated code/.test(node.textContent))[0];
  assert.ok(open, "and a button that opens the listing");
  open.click();
  await flush();
  const panel = page.dom.getElementById("generated-code");
  assert.ok(panel, "the listing re-opens even though the game was unmounted");
  assert.match(nodeText(panel), /function tap\(/);
});


test("reset asks twice, then clears the design, the game and the saved draft", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);
  assert.match(page.byId.get("roadmap-progress").textContent, /^16\/16 /);

  const reset = page.byId.get("reset-design");
  reset.click();
  await flush();
  assert.match(reset.textContent, /again/i, "the first click only arms the reset");
  assert.match(page.byId.get("roadmap-progress").textContent, /^16\/16 /, "nothing is cleared yet");

  reset.click();
  await flush();
  assert.match(page.byId.get("roadmap-progress").textContent, /^3\/16 /, "the second click clears the design");
  assert.equal(Boolean(findById(page.main, "generated-play")), false, "the game is gone");
  assert.equal(Boolean(findById(page.main, "generated-code")), false, "the code panel is gone");
  assert.ok(
    page.calls.some((call) => call.url === "/api/design/session" && call.init.method === "DELETE"),
    "the saved draft is deleted",
  );
  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /Design cleared/.test(text)), texts.join(" | "));
  assert.equal(texts.some((text) => /华容道/.test(text)), false, "the old conversation is gone");
});

test("a reset whose DELETE fails admits the server draft may come back", async () => {
  const page = boot({ deleteStatus: 503 });
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  page.byId.get("reset-design").click();
  await flush();
  page.byId.get("reset-design").click();
  await flush();

  assert.match(page.byId.get("roadmap-progress").textContent, /^3\/16 /, "the local reset still happens");
  assert.ok(
    chatTexts(page).some((text) => /could not be deleted/.test(text)),
    `the failure is admitted: ${chatTexts(page).join(" | ")}`,
  );
});

test("the chat input is a textarea: Enter sends, Shift+Enter keeps the newline", async () => {
  const page = boot();
  await flush();
  const input = page.byId.get("user-input");
  assert.equal(input.tagName, "TEXTAREA");

  input.value = "make a snake game";
  input.listeners.keydown[0]({ key: "Enter", shiftKey: true });
  await flush();
  assert.equal(chatTexts(page).some((text) => text === "make a snake game"), false, "Shift+Enter is a newline");
  assert.equal(input.value, "make a snake game", "the draft text is untouched");

  // IME confirmation (Chinese input) must never be read as a send.
  input.listeners.keydown[0]({ key: "Enter", shiftKey: false, isComposing: true });
  await flush();
  assert.equal(chatTexts(page).some((text) => text === "make a snake game"), false, "an IME confirmation is not a send");

  input.listeners.keydown[0]({ key: "Enter", shiftKey: false, preventDefault() {} });
  await flush();
  assert.ok(chatTexts(page).some((text) => text === "make a snake game"), "Enter sends");
  assert.equal(input.value, "", "the textarea is cleared after sending");
});

test("code notes restored from a draft are announced and traced", async () => {
  const page = boot({
    restoreDesign: {
      spec: schema.sampleDesign(),
      ledger: { fields: {} },
      notes: [{ file: "engine.js", line: 4, text: "keep moving", snippet: "function tap()" }],
      phase: "wait",
      language: "en",
    },
  });
  await flush();

  assert.ok(
    chatTexts(page).some((text) => /1 code note\(s\) restored/.test(text)),
    `the notes are not silent: ${chatTexts(page).join(" | ")}`,
  );
  const ready = page.logs.find(([label]) => label === "[promptplay] ready");
  assert.equal(ready[1].notes.length, 1);
});

test("a restored fork says which artifact it came from", async () => {
  const page = boot({
    restoreDesign: {
      spec: schema.sampleDesign(),
      ledger: { fields: {} },
      notes: [],
      phase: "wait",
      language: "en",
      parentArtifactId: "f".repeat(64),
    },
  });
  await flush();
  assert.ok(
    chatTexts(page).some((text) => /Based on artifact ffffffffffff/.test(text)),
    `the lineage is not silent: ${chatTexts(page).join(" | ")}`,
  );
});

test("the generated falling-blocks engine is covered by the reference and sandbox tests", () => {
  // The page no longer mounts an engine locally: the compiled source runs in the sandboxed frame.
  assert.ok(true);
});

test("a field can be edited from the checklist and the design recompiled", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);
  assert.ok(page.dom.getElementById("generated-frame"), "a compiled frame is mounted");
  assert.equal(page.byId.get("confirm").disabled, true, "confirm is disabled while playing");

  const rows = page.byId.get("roadmap").children;
  const nameRow = rows[0];
  nameRow.children[0].click();
  assert.equal(nameRow.children[0].tagName, "TEXTAREA", "prose edits in a wrapping textarea");
  assert.equal(nameRow.children[0].value, "华容道");
  nameRow.children[0].value = "华容道·改";
  nameRow.children[1].click();
  await flush();

  assert.equal(
    Boolean(findById(page.main, "generated-play")),
    false,
    "the stale game is removed when the design changes",
  );
  assert.equal(page.byId.get("confirm").disabled, false, "the fixed design can be confirmed again");

  page.byId.get("confirm").click();
  await flush();
  assert.ok(page.dom.getElementById("generated-frame"), "the fixed design is compiled again");
  assert.equal(page.calls.filter((call) => call.url === "/api/design/compile").length, 2);
  assert.ok(chatTexts(page).some((text) => /华容道·改/.test(text)), "the regenerated game uses the new name");
});

test("the play area has an edit button that returns to the design and recompiles", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  const section = findById(page.main, "generated-play");
  const editButton = section.children[0].children.find((node) => node.id === "edit-design");
  assert.ok(editButton, "the edit control is present");
  editButton.click();

  assert.equal(Boolean(findById(page.main, "generated-play")), false);
  assert.ok(chatTexts(page).some((text) => /Back to editing/.test(text)), "the chat explains the return");
  assert.equal(page.byId.get("confirm").disabled, false);

  page.byId.get("confirm").click();
  await flush();
  assert.ok(page.dom.getElementById("generated-frame"), "regenerating mounts a fresh compiled frame");
  assert.equal(page.calls.filter((call) => call.url === "/api/design/compile").length, 2);
});

test("an available probe upgrades the page to the live model; a failed call degrades to the stub", async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        updates: { "meta.name": "Cloud Hopper" },
        reply: "Sure — a cloud-hopping game.",
        language: "en",
      }),
    };
  };
  try {
    const page = boot({ probeBody: { available: true, reason: "ok" } });
    await flush();
    page.byId.get("user-input").value = "make a cloud game";
    page.byId.get("send").click();
    await flush();

    assert.ok(chatTexts(page).includes("Sure — a cloud-hopping game."), "the model's reply is shown");
    assert.equal(
      chatTexts(page).some((text) => /Let's work on/.test(text)),
      false,
      "the live reply is the only guidance (no extra deterministic nudge)",
    );
    const turn = calls.find((call) => call.body && call.body.kind === "turn");
    assert.ok(turn, "the live provider ran a turn");
    assert.equal(turn.body.language, "en");
    assert.ok(Array.isArray(turn.body.remaining) && turn.body.remaining.length > 0, "the remaining fields travel with the turn");
    // The list is in design order, so the model's first suggestion is the game's idea — not its name
    // (D39): the checklist order would have trained it to ask for the title first.
    assert.equal(turn.body.remaining[0].key, "concept");
    assert.ok(Array.isArray(turn.body.history) && turn.body.history.length >= 2, "the recent chat travels with the turn");

    // The model goes down: the same session answers through the deterministic provider, once.
    global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    page.byId.get("user-input").value = "make a snake game";
    page.byId.get("send").click();
    await flush();
    const texts = chatTexts(page);
    assert.ok(texts.some((text) => /locally/.test(text)), "the fallback is announced once");
    assert.ok(texts.some((text) => /Snake/.test(text)), `the stub answered: ${texts.join(" | ")}`);
  } finally {
    global.fetch = originalFetch;
  }
});




test("a double click on confirm generates only once", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();

  const confirm = page.byId.get("confirm");
  assert.equal(confirm.disabled, false, "the filled checklist is reviewable");
  confirm.click(); // the self-check reports the five suggestions
  await flush();
  confirm.click(); // the user keeps them: this press builds
  confirm.click(); // a press while it is already building must not build again
  await flush();

  assert.equal(
    page.calls.filter((call) => call.url === "/api/design/compile").length,
    1,
    "a double click must not compile twice",
  );
});


test("the confirm self-check reports the agent's suggestions, and the second press keeps them", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();

  assert.match(page.byId.get("roadmap-progress").textContent, /^16\/16 /, "the content is complete…");
  const rows = page.byId.get("roadmap").children;
  assert.equal(
    rows.filter((row) => /roadmap-proposed/.test(row.className)).length,
    0,
    "the checklist no longer carries the bookkeeping state",
  );
  const confirm = page.byId.get("confirm");
  assert.equal(confirm.disabled, false, "…and the self-check is offered");

  // The first press reports the five gate decisions as Spark's suggestions — and builds nothing.
  confirm.click();
  await flush();
  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /still my suggestion/.test(text)), texts.join(" | "));
  assert.match(confirm.textContent, /Keep them and build/);
  assert.equal(
    page.calls.filter((call) => call.url === "/api/design/compile").length,
    0,
    "nothing is built before the user owns the decisions",
  );

  // The second press on the unchanged design is the user saying "yes, those are mine".
  confirm.click();
  await flush();
  assert.equal(page.calls.filter((call) => call.url === "/api/design/compile").length, 1);
});

test("Save draft writes the design to the server before it says it did", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();

  page.byId.get("save-draft").click();
  await flush();

  const put = page.calls.find((call) => call.url === "/api/design/session" && call.init.method === "PUT");
  assert.ok(put, "the draft is written to the server");
  const body = JSON.parse(put.init.body);
  assert.equal(body.spec.rules.mechanicKind, "sliding-blocks", "the whole design travels");
  assert.equal(body.ledger.fields.mechanic.source, "preset", "provenance survives the save");
  assert.equal(body.phase, "wait");
  // Only after the PUT resolves is the "draft saved" line true.
  assert.ok(chatTexts(page).some((text) => /草稿已保存/.test(text)), chatTexts(page).join(" | "));
});

test("a saved design is restored on the next visit, with its open proposals still open", async () => {
  const spec = schema.sampleDesign();
  const page = boot({
    restoreDesign: { spec, ledger: { fields: { mechanic: { state: "proposed", source: "preset" } } }, phase: "wait", language: "en" },
  });
  await flush();

  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /Welcome back/.test(text)), `the return is announced: ${texts.join(" | ")}`);
  assert.match(page.byId.get("roadmap-progress").textContent, /^16\/16 /);
  // The proposal survived the reload, so the self-check still reports it — a saved draft is not a done deal.
  assert.equal(page.byId.get("confirm").disabled, false);
  page.byId.get("confirm").click();
  await flush();
  assert.ok(
    chatTexts(page).some((text) => /still my suggestion/.test(text)),
    `the suggestions survived the reload: ${chatTexts(page).join(" | ")}`,
  );
});

test("a draft that no longer matches the contract is ignored, and the page starts fresh", async () => {
  const page = boot({ restoreDesign: { spec: { nope: true }, ledger: { fields: {} } } });
  await flush();

  assert.match(page.byId.get("roadmap-progress").textContent, /^3\/16 /, "a fresh checklist");
  assert.equal(chatTexts(page).some((text) => /Welcome back/.test(text)), false);
});

test("a failed save never claims the draft was saved", async () => {
  const page = boot({ saveStatus: 503 });
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();

  page.byId.get("save-draft").click();
  await flush();

  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /couldn't save/.test(text)), `the failure is admitted: ${texts.join(" | ")}`);
  assert.equal(texts.some((text) => /Draft saved/.test(text)), false, "no false claim");
});

test("a draft endpoint that is down never takes the design page with it", async () => {
  const page = boot({ restoreStatus: 503 });
  await flush();

  assert.deepEqual(page.warns, [], "init must not throw or warn");
  assert.match(page.byId.get("roadmap-progress").textContent, /^3\/16 /);
  // The page still works: a turn runs against the stub exactly as before.
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  assert.match(page.byId.get("roadmap-progress").textContent, /^16\/16 /);
});


test("the design review shows an impossible win condition, and never blocks the gate", async () => {
  // The user's own example, made impossible: 5 levels × 3 gems = 15 available, but 20 needed.
  const spec = schema.sampleDesign();
  spec.rules.goal = { kind: "collect", target: 20, perLevel: 3, levels: 5 };
  const page = boot({ restoreDesign: { spec, ledger: { fields: {} }, phase: "wait", language: "en" } });
  await flush();

  const list = page.byId.get("design-review");
  assert.equal(list.hidden, false, "the review is shown");
  assert.equal(list.children.length, 1);
  assert.match(list.children[0].textContent, /impossible/i);
  assert.match(list.children[0].textContent, /15/, "it names the arithmetic");
  assert.match(list.children[0].className, /review-block/);
  assert.ok(
    chatTexts(page).some((text) => /worth a look/.test(text)),
    `the agent mentions it once: ${chatTexts(page).join(" | ")}`,
  );

  // Advice, not a gate: the review changes nothing about what may be confirmed — the self-check
  // still reports the outstanding suggestions instead of skipping straight to generation, then the
  // building press restates the advice without blocking the build.
  page.byId.get("confirm").click();
  await flush();
  assert.ok(
    chatTexts(page).some((text) => /still my suggestion/.test(text)),
    "an impossible goal does not make the review skip the self-check",
  );
  page.byId.get("confirm").click();
  await flush();
  assert.ok(
    chatTexts(page).some((text) => /review note/.test(text)),
    "the building press restates the review advice",
  );
  assert.equal(
    page.calls.filter((call) => call.url === "/api/design/compile").length,
    1,
    "advice never blocks the build",
  );
});

test("a design whose win condition is slack is flagged, with the numbers", async () => {
  const spec = schema.sampleDesign();
  spec.rules.goal = { kind: "collect", target: 10, perLevel: 3, levels: 5 };
  const page = boot({ restoreDesign: { spec, ledger: { fields: {} }, phase: "wait", language: "en" } });
  await flush();

  const item = page.byId.get("design-review").children[0];
  assert.match(item.className, /review-warn/);
  assert.match(item.textContent, /15/);
  assert.match(item.textContent, /10/);
  assert.match(item.textContent, /miss 5/, "it says how many can be missed");
});

test("a design with no numbers gets no review at all", async () => {
  const page = boot();
  await flush();
  assert.equal(page.byId.get("design-review").hidden, true);
  assert.equal(page.byId.get("design-review").children.length, 0);
  assert.equal(chatTexts(page).some((text) => /worth a look/.test(text)), false);
});

test("the review travels with the turn, so the voice can mention it", async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, json: async () => ({ updates: {}, reply: "Noted." }) };
  };
  try {
    const spec = schema.sampleDesign();
    spec.rules.goal = { kind: "collect", target: 20, perLevel: 3, levels: 5 };
    const page = boot({
      probeBody: { available: true, reason: "ok" },
      restoreDesign: { spec, ledger: { fields: {} }, phase: "wait", language: "en" },
    });
    await flush();
    page.byId.get("user-input").value = "怎么样？";
    page.byId.get("send").click();
    await flush();

    const turn = calls.find((call) => call.body && call.body.kind === "turn");
    assert.ok(turn, "the live provider ran a turn");
    assert.ok(Array.isArray(turn.body.review) && turn.body.review.length > 0, "the findings travel");
    assert.equal(turn.body.review[0].id, "goalUnreachable");
  } finally {
    global.fetch = originalFetch;
  }
});


test("PoC tracing prints the design JSON to the console", async () => {
  const page = boot();
  await flush();
  // The ready state is traced, so a demo can show the (empty) contract from the first second.
  const ready = page.logs.find(([label]) => label === "[promptplay] ready");
  assert.ok(ready, "the page traces its ready state");
  assert.equal(ready[1].spec.meta.category, "solo");

  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();

  const turn = page.logs.find(([label]) => label === "[promptplay] turn");
  assert.ok(turn, "a turn is traced");
  const payload = turn[1];
  assert.equal(payload.message, "做一个华容道");
  assert.equal(payload.spec.rules.mechanicKind, "sliding-blocks", "the whole spec is printed");
  assert.ok(payload.ledger && payload.ledger.fields, "the ledger travels with it");
  assert.ok(Array.isArray(payload.review), "and the review");
});

test("a review finding can be repaired in one click, as the user's own edit", async () => {
  const spec = schema.sampleDesign();
  spec.rules.goal = { kind: "collect", target: 10, perLevel: 3, levels: 5 };
  const page = boot({ restoreDesign: { spec, ledger: { fields: {} }, phase: "wait", language: "en" } });
  await flush();

  const item = page.byId.get("design-review").children[0];
  assert.match(item.className, /review-warn/);
  const fix = item.children.find((node) => /review-fix/.test(node.className));
  assert.ok(fix, "the finding offers a repair");
  assert.match(fix.textContent, /15/, "it names the number it will use");

  fix.click();
  await flush();

  assert.equal(page.byId.get("design-review").hidden, true, "the finding is gone");
  const traced = page.logs.find(([label]) => label === "[promptplay] review-fix");
  assert.ok(traced, "the repair is traced");
  assert.equal(traced[1].spec.rules.goal.target, 15);
  assert.equal(traced[1].spec.rules.goal.perLevel, 3, "the rest of the numbers are untouched");
});

test("the win condition's numbers are edited beside its sentence", async () => {
  const page = boot();
  await flush();
  const rows = page.byId.get("roadmap").children;
  const winRow = rows[7]; // name, type, concept, mechanic, board, input, rules, winlose
  winRow.children[0].click();

  assert.equal(winRow.children[0].tagName, "TEXTAREA", "the sentence is a wrapping editor");
  const goalWrap = winRow.children[1];
  assert.match(goalWrap.className, /roadmap-goal/);
  assert.equal(goalWrap.children.length, 3, "target, per level, levels");

  winRow.children[0].value = JSON.stringify({ win: "收集 10 个宝石", lose: "时间用完" });
  const numbers = goalWrap.children.map((label) => label.children[0]);
  numbers[0].value = "10";
  numbers[1].value = "3";
  numbers[2].value = "5";
  winRow.children[2].click(); // Save
  await flush();

  const traced = page.logs.find(([label]) => label === "[promptplay] edit");
  // (The object comes from the page's VM context, so compare its values, not its prototype.)
  assert.equal(traced[1].spec.rules.goal.kind, "");
  assert.equal(traced[1].spec.rules.goal.target, 10);
  assert.equal(traced[1].spec.rules.goal.perLevel, 3);
  assert.equal(traced[1].spec.rules.goal.levels, 5);
  assert.equal(traced[1].spec.rules.win, "收集 10 个宝石");
  // And the review immediately has something to say about it: 15 available, 10 needed.
  assert.equal(page.byId.get("design-review").hidden, false);
  const item = page.byId.get("design-review").children[0];
  assert.match(item.className, /review-warn/);
  assert.equal(item.children.length, 1, "the finding carries its repair button");
  assert.match(item.children[0].className, /review-fix/);
});


// ── the Studio shell (D54) ─────────────────────────────────────────────────────────────────────
// These cases drive the three-column workspace: the project list, the canvas tabs, restoring a
// project's last build, the guest gate and creating a project.

/** A full project record as `/api/designs/:id` returns it. */
function projectRecord(id, title, spec, extra = {}) {
  return {
    id,
    title,
    mechanic: (spec.rules && spec.rules.mechanicKind) || null,
    spec,
    ledger: { fields: {} },
    phase: "wait",
    language: "en",
    notes: [],
    parentArtifactId: null,
    updatedAt: 1710000000000,
    latestBuildId: null,
    latestBuildStatus: null,
    ...extra,
  };
}

test("the Studio lists projects, opens one, and switching stops the running game", async () => {
  const klotski = schema.sampleDesign();
  klotski.name = "华容道";
  const snake = schema.emptyDesign();
  snake.name = "贪吃蛇";
  const projectApi = {
    projects: [projectRecord("p1", "华容道", klotski), projectRecord("p2", "贪吃蛇", snake)],
  };
  const page = boot({ projectApi });
  await flush();

  assert.equal(page.byId.get("studio-title").textContent, "华容道", "the first project is open");
  const rows = findAll(
    page.byId.get("studio-projects"),
    (node) => typeof node.className === "string" && node.className.split(" ").includes("studio-project"),
  );
  assert.equal(rows.length, 2, "both projects are in the sidebar");

  // Build the open project, so the switch has a running game to stop.
  await confirmTwice(page);
  assert.ok(page.dom.getElementById("generated-frame"));

  const second = rows.find((row) => row.dataset.designId === "p2");
  assert.ok(second, "the second project has a row");
  second.children[0].click(); // its main button
  await flush();

  assert.equal(page.byId.get("studio-title").textContent, "贪吃蛇", "the other project is now open");
  assert.equal(Boolean(findById(page.main, "generated-play")), false, "the previous game is stopped");
  assert.ok(
    page.calls.some((call) => call.url === "/api/designs/p1" && call.init.method === "PUT"),
    "the previous project was saved before switching",
  );
});

test("a build opens the Preview tab; Edit design returns to Design", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  assert.equal(page.byId.get("studio-tab-preview").getAttribute("aria-selected"), "true");
  assert.equal(page.byId.get("studio-preview-pane").hidden, false);
  assert.equal(page.byId.get("studio-design-pane").hidden, true);

  const edit = page.dom.getElementById("edit-design");
  assert.ok(edit, "the preview offers a way back to editing");
  edit.click();
  assert.equal(page.byId.get("studio-tab-design").getAttribute("aria-selected"), "true");
  assert.equal(page.byId.get("studio-design-pane").hidden, false);
  assert.equal(page.byId.get("studio-preview-pane").hidden, true);
});

test("reopening a project restores its newest build into the preview", async () => {
  const spec = schema.sampleDesign();
  spec.name = "华容道";
  const projectApi = {
    projects: [projectRecord("p1", "华容道", spec, { latestBuildId: "b1", latestBuildStatus: "tested" })],
    builds: {
      p1: {
        buildId: "b1",
        status: "tested",
        engineSource: COMPILED_SOURCE,
        manifest: { name: "Compiled fixture" },
        ui: {},
        report: { ok: true },
      },
    },
  };
  const page = boot({ projectApi });
  await flush();

  const frame = page.dom.getElementById("generated-frame");
  assert.ok(frame, "the stored build is mounted");
  assert.ok(frame.listeners && frame.listeners.load, "the frame listens for its load");
  assert.equal(page.byId.get("studio-tab-preview").getAttribute("aria-selected"), "true");
  frame.listeners.load[0]();
  assert.equal(frame.messages[0].source, COMPILED_SOURCE);
});

test("an account with no projects gets one, and New game creates another", async () => {
  const projectApi = { projects: [] };
  const page = boot({ projectApi });
  await flush();

  assert.equal(projectApi.projects.length, 1, "the first visit is given a project");
  assert.equal(page.byId.get("studio-title").textContent, "Untitled game");

  page.byId.get("studio-new").click();
  await flush();
  assert.equal(projectApi.projects.length, 2, "New game creates a project");
  assert.equal(
    page.calls.filter((call) => call.url === "/api/designs" && call.init.method === "POST").length,
    2,
    "the first project and the one the button asked for",
  );
});

test("a guest sees the way in instead of a dead workspace", async () => {
  const page = boot({ projectStatus: 401 });
  await flush();
  assert.equal(page.byId.get("studio-gate").hidden, false);
});



test("a project can be renamed inline, and the new name is saved", async () => {
  const page = boot({ projectApi: { projects: [projectRecord("p1", "华容道", schema.emptyDesign())] } });
  await flush();

  page.byId.get("studio-rename").click();
  const editor = page.byId.get("studio-title-edit").children[0];
  assert.equal(editor.tagName, "INPUT", "the title becomes an input");
  editor.value = "华容道 2";
  editor.listeners.keydown[0]({ key: "Enter", preventDefault() {} });
  await flush();

  assert.equal(page.byId.get("studio-title").textContent, "华容道 2");
  assert.ok(
    page.calls.some((call) => call.url === "/api/designs/p1" && call.init.method === "PUT"),
    "the rename is saved",
  );
});

test("deleting a project asks twice, then opens the next project", async () => {
  const first = projectRecord("p1", "华容道", schema.emptyDesign());
  const second = projectRecord("p2", "贪吃蛇", schema.emptyDesign());
  const page = boot({ projectApi: { projects: [first, second] } });
  await flush();

  const rowOf = () => findAll(
    page.byId.get("studio-projects"),
    (node) => typeof node.className === "string" && node.className.split(" ").includes("studio-project"),
  ).find((row) => row.dataset.designId === "p1");
  rowOf().children[1].click(); // arm
  assert.match(rowOf().children[1].textContent, /again/i);
  rowOf().children[1].click(); // confirm
  await flush();

  assert.equal(
    page.calls.filter((call) => call.url === "/api/designs/p1" && call.init.method === "DELETE").length,
    1,
  );
  assert.equal(page.byId.get("studio-title").textContent, "贪吃蛇", "the next project opens");
});

test("an idea chip starts a game in an untouched project", async () => {
  const page = boot({ projectApi: { projects: [projectRecord("p1", null, schema.emptyDesign())] } });
  await flush();

  page.byId.get("studio-ideas").children[0].click();
  await flush();

  assert.ok(
    chatTexts(page).some((text) => /Make a .+ game/.test(text)),
    `the idea becomes the first message: ${chatTexts(page).join(" | ")}`,
  );
  assert.equal(
    page.calls.filter((call) => call.url === "/api/designs" && call.init.method === "POST").length,
    0,
    "an untouched project is reused",
  );
});

test("the confirm self-check lists the pending decisions as tickable rows, and ticking one confirms just that field (D56)", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  page.byId.get("confirm").click();
  await flush();

  const cards = findAll(page.byId.get("chat-log"), (node) => /chat-decisions/.test(node.className || ""));
  assert.equal(cards.length, 1, "one decision card, not a pile of prose");
  const head = findAll(cards[0], (node) => /decide-head/.test(node.className || ""))[0];
  assert.match(head.textContent, /to confirm/);
  const rows = findAll(cards[0], (node) => /decide-item/.test(node.className || ""));
  assert.equal(rows.length, 5, "all five gate proposals are rows");

  const board = rows.find((row) => row.dataset.item === "proposal:board");
  assert.ok(board, "the board proposal is one of them");
  const spark = findAll(board, (node) => /decide-spark/.test(node.className || ""))[0];
  assert.match(spark.textContent, /Let Spark decide: grid 20/, "the Spark button names its suggestion");
  const box = findAll(board, (node) => /decide-box/.test(node.className || ""))[0];
  assert.equal(box.attributes.role, "checkbox");
  box.click();
  await flush();

  const traceLog = page.logs.find(([label]) => label === "[promptplay] decision");
  assert.ok(traceLog, "the click is traced");
  assert.equal(traceLog[1].ledger.fields.board.state, "confirmed", "only the ticked field is the user's");
  assert.equal(traceLog[1].ledger.fields.concept.state, "proposed", "the others stay proposed");

  const after = findAll(page.byId.get("chat-log"), (node) => /chat-decisions/.test(node.className || ""));
  assert.equal(after.length, 1, "the card is refreshed, never duplicated");
  const left = findAll(after[0], (node) => /decide-item/.test(node.className || ""));
  assert.equal(left.length, 4, "the ticked row leaves the card");
  assert.equal(left.some((row) => row.dataset.item === "proposal:board"), false);
});

test("a brief assumption is confirmed from the chat card, with Spark's suggestion on the button (D56)", async () => {
  const spec = schema.sampleDesign();
  spec.brief.assumptions = [{
    text: "2–4 players at a party", about: "audience", confidence: 0.6, basis: "user said party", confirmed: false,
  }];
  const confirmed = { state: "confirmed", source: "user" };
  const page = boot({
    restoreDesign: {
      spec,
      ledger: { fields: { concept: confirmed, mechanic: confirmed, winlose: confirmed, board: confirmed, difficulty: confirmed } },
      phase: "wait",
      language: "en",
    },
  });
  await flush();

  const cards = findAll(page.byId.get("chat-log"), (node) => /chat-decisions/.test(node.className || ""));
  assert.equal(cards.length, 1, "the restored design's open assumption is offered as a card");
  const row = findAll(cards[0], (node) => /decide-assumption/.test(node.className || ""))[0];
  const label = findAll(row, (node) => /decide-text/.test(node.className || ""))[0];
  assert.match(label.textContent, /2–4 players at a party/);
  const spark = findAll(row, (node) => /decide-spark/.test(node.className || ""))[0];
  assert.match(spark.textContent, /Let Spark decide: 2–4 players at a party/);
  spark.click();
  await flush();

  assert.equal(page.byId.get("design-review").hidden, true, "the assumption is confirmed");
  await new Promise((resolve) => setTimeout(resolve, 700));
  await flush();
  const put = page.calls.filter((call) => call.url === "/api/design/session" && call.init.method === "PUT").pop();
  assert.ok(put, "the decision was saved");
  assert.equal(JSON.parse(put.init.body).spec.brief.assumptions[0].confirmed, true);
  const left = findAll(page.byId.get("chat-log"), (node) => /chat-decisions/.test(node.className || ""));
  assert.equal(left.length, 0, "the card leaves once nothing is pending");
  assert.ok(chatTexts(page).some((entry) => /nothing left to decide/.test(entry)));
});

test("a review finding's repair is offered and applied from the chat card (D56)", async () => {
  const spec = schema.sampleDesign();
  spec.rules.goal = { kind: "collect", target: 20, perLevel: 3, levels: 5 };
  const page = boot({ restoreDesign: { spec, ledger: { fields: {} }, phase: "wait", language: "en" } });
  await flush();

  const cards = findAll(page.byId.get("chat-log"), (node) => /chat-decisions/.test(node.className || ""));
  assert.equal(cards.length, 1, "the impossible goal is on the card");
  const row = findAll(cards[0], (node) => /decide-review/.test(node.className || ""))[0];
  assert.ok(row, "the review finding is a row");
  const spark = findAll(row, (node) => /decide-spark/.test(node.className || ""))[0];
  assert.match(spark.textContent, /Let Spark decide: Lower the target to 15/);
  spark.click();
  await flush();
  assert.equal(page.byId.get("design-review").hidden, true, "the repair fixes the finding");

  await new Promise((resolve) => setTimeout(resolve, 700));
  await flush();
  const put = page.calls.filter((call) => call.url === "/api/design/session" && call.init.method === "PUT").pop();
  assert.ok(put, "the repair was saved");
  assert.equal(JSON.parse(put.init.body).spec.rules.goal.target, 15);
});

test("the chat box grows with its content and never shrinks while typing (D56)", async () => {
  const page = boot();
  await flush();
  const input = page.byId.get("user-input");
  input.scrollHeight = 42;
  input.listeners.input[0]({ type: "input" });
  assert.equal(input.style.height, "44px", "content + the 1px borders");

  // The old bug: each keystroke measured again from the settable height and shrank by the border.
  for (let index = 0; index < 5; index += 1) input.listeners.input[0]({ type: "input" });
  assert.equal(input.style.height, "44px", "the same content keeps the same height");

  input.scrollHeight = 100;
  input.listeners.input[0]({ type: "input" });
  assert.equal(input.style.height, "102px", "more lines make it taller");

  input.scrollHeight = 500;
  input.listeners.input[0]({ type: "input" });
  assert.equal(input.style.height, "160px", "it is capped at the CSS max-height");
});

test("waiting for the model shows a rotating thinking bubble with a label (D58)", async () => {
  const originalFetch = global.fetch;
  let release = null;
  global.fetch = async (url, init) => {
    if (String(url) === "/api/design/llm" && init && init.method === "POST") {
      return new Promise((resolve) => {
        release = () => resolve({ ok: true, status: 200, json: async () => ({ updates: {}, reply: "Sure." }) });
      });
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try {
    const page = boot({ probeBody: { available: true, reason: "ok" } });
    await flush();
    page.byId.get("user-input").value = "hello";
    page.byId.get("send").click();
    await flush();

    const log = page.byId.get("chat-log");
    const typing = findAll(log, (node) => /chat-typing/.test(node.className || ""))[0];
    assert.ok(typing, "the waiting indicator is in the chat");
    const spinner = findAll(typing, (node) => /typing-spinner/.test(node.className || ""))[0];
    assert.ok(spinner, "the indicator carries a spinner (animated in CSS)");
    const label = findAll(typing, (node) => /typing-label/.test(node.className || ""))[0];
    assert.match(label.textContent, /thinking/i);

    release();
    await flush();
    assert.equal(
      findAll(page.byId.get("chat-log"), (node) => /chat-typing/.test(node.className || "")).length,
      0,
      "the spinner leaves when the reply lands",
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test("the compile asks for a stage stream and reads its NDJSON result (D58)", async () => {
  const page = boot({
    compileStream: [
      { stage: "restating" },
      { stage: "codegen", attempt: 1 },
      { stage: "validated", attempt: 1, ok: true, errors: [] },
      { stage: "done" },
    ],
  });
  await flush();
  page.byId.get("user-input").value = "我想做数独";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  const compileCalls = page.calls.filter((call) => call.url === "/api/design/compile");
  assert.equal(compileCalls.length, 1);
  assert.equal(JSON.parse(compileCalls[0].init.body).stream, true, "the request asks for a stream");
  assert.equal(compileCalls[0].init.headers.accept, "application/x-ndjson");
  const compiledLog = page.logs.find(([label]) => label === "[promptplay] compile");
  assert.ok(compiledLog && compiledLog[1].ok === true, "the NDJSON result built and mounted the game");
  assert.equal(findAll(page.byId.get("chat-log"), (node) => /chat-typing/.test(node.className || "")).length, 0);
});

test("a compiled build shows its prompt and the model's thinking in the Code tab (D57/D58)", async () => {
  const trace = {
    promptSystem: "You are a senior browser-game engineer.",
    promptUser: JSON.stringify({ instruction: "make the cells bigger" }),
    instruction: "make the cells bigger",
    changes: ["brief.base.cell.px: 36 → 40"],
    restatement: { goal: "Fill a 9×9 grid so each row, column and box holds 1–9 once.", assumptions: [] },
    plan: { layout: "one static 9×9 grid", interactions: "tap + place", rendering: "update cell text" },
    review: { pass: true, findings: [] },
    reviewMode: "advisory",
    attempts: [{ attempt: 1, thinking: "First I lay out the 9×9 grid and the 3×3 boxes.", errors: [] }],
  };
  const page = boot({ compileTrace: trace });
  await flush();
  page.byId.get("user-input").value = "我想做数独";
  page.byId.get("send").click();
  await flush();
  await confirmTwice(page);

  const codeBody = page.byId.get("studio-code-body");
  const text = nodeText(codeBody);
  assert.match(text, /How this build was made/, "the Code tab explains how the build was made");
  assert.match(text, /What it understood: Fill a 9×9 grid/, "the restatement is shown");
  assert.match(text, /Builder's plan: one static 9×9 grid/, "the builder's plan is shown (D60)");
  assert.match(text, /Builder's self-review \(advisory\): passed/, "model feedback is clearly advisory");
  assert.match(text, /brief\.base\.cell\.px: 36 → 40/, "the changes are listed");

  const toggles = findAll(codeBody, (node) => /build-trace-toggle/.test(node.className || ""));
  assert.ok(toggles.length >= 2, "the prompt and the thinking each have a toggle");
  const thinkingToggle = toggles.find((node) => /What the model thought/.test(node.textContent));
  assert.ok(thinkingToggle, "there is a thinking toggle");
  const pre = findAll(thinkingToggle.parentNode, (node) => /build-trace-text/.test(node.className || ""))[0];
  assert.equal(pre.hidden, true, "the thinking starts collapsed");
  assert.match(pre.textContent, /First I lay out the 9×9 grid/);
  thinkingToggle.click();
  assert.equal(pre.hidden, false, "clicking reveals the thinking");
});

test("a project lists its build history and opens an older build's trace (D57)", async () => {
  const spec = schema.sampleDesign();
  spec.name = "数独";
  const projectApi = {
    projects: [projectRecord("p1", "数独", spec, { latestBuildId: "b2", latestBuildStatus: "tested" })],
    builds: {
      p1: {
        buildId: "b2",
        status: "tested",
        engineSource: COMPILED_SOURCE,
        manifest: { name: "Compiled fixture" },
        ui: {},
        report: { ok: true },
      },
    },
    history: [
      { buildId: "b2", status: "tested", instruction: "make the cells bigger", changes: [] },
      { buildId: "b1", status: "tested", instruction: "", changes: ["brief.base.cell.px: 36 → 30"] },
    ],
    traces: {
      b1: {
        buildId: "b1",
        promptSystem: "SYSTEM PROMPT",
        promptUser: "{\"spec\":{}}",
        trace: {
          changes: ["brief.base.cell.px: 36 → 30"],
          restatement: { goal: "Fill the grid.", assumptions: [] },
          attempts: [{ attempt: 1, thinking: "Older build: I used a static grid.", errors: [] }],
        },
      },
    },
  };
  const page = boot({ projectApi });
  await flush();

  const codeBody = page.byId.get("studio-code-body");
  assert.match(nodeText(codeBody), /Build history \(2\)/, "the project's builds are listed");
  const traceButtons = findAll(codeBody, (node) => /build-trace-btn/.test(node.className || ""));
  assert.equal(traceButtons.length, 2);
  const older = traceButtons.find((node) => node.dataset.buildId === "b1");
  assert.ok(older, "the older build has a trace button");
  older.click();
  await flush();

  const text = nodeText(page.byId.get("studio-code-body"));
  assert.match(text, /Older build: I used a static grid/, "the fetched trace is shown");
  assert.match(text, /What it understood: Fill the grid\./);
});
