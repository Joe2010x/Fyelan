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
const llm = require("../promptplay/llm.js");
const generate = require("../promptplay/generate.js");
const i18n = require("../scripts/i18n.js");

const SOURCE = fs.readFileSync(path.join(__dirname, "../scripts/promptplay-design.js"), "utf8");

function element(tag) {
  return {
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
function boot({ probeStatus = 200, probeBody = { available: false, reason: "no_key" } } = {}) {
  const { dom, byId, main } = makeDocument();
  const observers = [];
  const warns = [];
  const calls = [];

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
    console: { warn: (...args) => warns.push(args.join(" ")), log: () => {}, error: () => {} },
    document: dom,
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
      if (String(url) === "/api/design/llm") return respond(probeStatus, probeBody);
      if (String(url) === "/api/design/generate") {
        // Mirror the real endpoint: the same deterministic generator, returning the data only.
        const spec = init && init.body ? JSON.parse(init.body).spec : null;
        const local = generate.generatePackage(spec);
        return local.ok
          ? respond(200, { ok: true, kind: local.kind, manifest: local.package.manifest, ui: local.package.ui })
          : respond(422, { ok: false, reason: local.reason });
      }
      return respond(404, {});
    },
  };
  context.window = context;
  context.globalThis = context;
  context.FyelanPromptPlaySchema = schema;
  context.FyelanPromptPlayPersona = persona;
  context.FyelanPromptPlayFields = fields;
  context.FyelanPromptPlaySafety = safety;
  context.FyelanPromptPlayPhrases = phrases;
  context.FyelanPromptPlayKnowledge = knowledge;
  context.FyelanPromptPlayLoop = loop;
  context.FyelanPromptPlayLlm = llm;
  context.FyelanPromptPlayGenerate = generate;
  context.FyelanI18n = i18n;

  vm.createContext(context);
  vm.runInContext(SOURCE, context, { filename: "promptplay-design.js" });
  return { context, dom, byId, main, observers, warns, calls };
}

async function flush() {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function chatTexts(page) {
  return page.byId.get("chat-log").children.map((node) => node.textContent);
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
  assert.ok(texts.some((text) => /确认/.test(text)), `the all-green confirm offer is spoken in Chinese: ${texts.join(" | ")}`);
  assert.match(page.byId.get("roadmap-progress").textContent, /^16\/16 /);
  assert.equal(page.byId.get("confirm").disabled, false);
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
  assert.ok(texts.some((text) => /确认吗/.test(text)), "the stub's confirm offer is re-worded in Chinese");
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

test("a confirmed design generates and mounts the playable baseline", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();

  const confirm = page.byId.get("confirm");
  assert.equal(confirm.disabled, false);
  confirm.click();
  await flush();

  const texts = chatTexts(page);
  assert.ok(texts.some((text) => /Design confirmed/.test(text)), texts.join(" | "));
  assert.ok(texts.some((text) => /play right now/.test(text)), texts.join(" | "));
  assert.ok(
    page.main.children.some((node) => node.id === "generated-play"),
    "the game is mounted, not just announced",
  );
  assert.equal(page.calls.filter((call) => call.url === "/api/design/generate").length, 1);
});

test("the generated Klotski board is playable: clicking a block moves it", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  page.byId.get("confirm").click();
  await flush();

  const surface = page.byId.get("game-surface");
  assert.equal(surface.children.length, 30, "20 background cells + 10 blocks");
  const soldier = surface.children.find((node) => node.getAttribute("aria-label") === "soldier-3");
  assert.ok(soldier, "the blocks are rendered");
  soldier.click();
  assert.match(page.byId.get("game-score").textContent, /Moves: 1/, "a click slides a legal block");
});

test("the generated falling-blocks game renders a board and a falling piece", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个俄罗斯方块";
  page.byId.get("send").click();
  await flush();
  page.byId.get("confirm").click();
  await flush();

  const surface = page.byId.get("game-surface");
  assert.equal(surface.children.length, 200, "a 10×20 board");
  await flush();
  const painted = surface.children.filter((cell) => /#/.test(cell.style.background || ""));
  assert.ok(painted.length > 0, "the first frame spawns and paints a falling piece");
  assert.match(page.byId.get("game-score").textContent, /Lines:/);
});

test("a field can be edited from the checklist and the game regenerated", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  page.byId.get("confirm").click();
  await flush();
  assert.equal(page.byId.get("game-surface").children.length, 30, "a game is mounted");
  assert.equal(page.byId.get("confirm").disabled, true, "confirm is disabled while playing");

  // Click the first row's label → an inline editor, prefilled with the current name.
  const rows = page.byId.get("roadmap").children;
  const nameRow = rows[0];
  nameRow.children[0].click();
  assert.equal(nameRow.children[0].tagName, "INPUT");
  assert.equal(nameRow.children[0].value, "华容道");
  nameRow.children[0].value = "华容道·改";
  nameRow.children[1].click(); // Save
  await flush();

  assert.equal(
    page.main.children.some((node) => node.id === "generated-play"),
    false,
    "the stale game is removed when the design changes",
  );
  assert.equal(page.byId.get("confirm").disabled, false, "the fixed design can be confirmed again");

  page.byId.get("confirm").click();
  await flush();
  assert.equal(page.byId.get("game-surface").children.length, 30, "the fixed design is mounted again");
  assert.ok(chatTexts(page).some((text) => /华容道·改/.test(text)), "the regenerated game uses the new name");
});

test("the play area has an edit button that returns to the design and regenerates", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();
  page.byId.get("confirm").click();
  await flush();

  const section = page.main.children.find((node) => node.id === "generated-play");
  const editButton = section.children[0].children.find((node) => node.id === "edit-design");
  assert.ok(editButton, "the edit control is present");
  editButton.click();

  assert.equal(page.main.children.some((node) => node.id === "generated-play"), false);
  assert.ok(chatTexts(page).some((text) => /Back to editing/.test(text)), "the chat explains the return");
  assert.equal(page.byId.get("confirm").disabled, false);

  page.byId.get("confirm").click();
  await flush();
  assert.equal(page.byId.get("game-surface").children.length, 30, "regenerating mounts a fresh board");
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




test("confirming twice quickly generates only once", async () => {
  const page = boot();
  await flush();
  page.byId.get("user-input").value = "做一个华容道";
  page.byId.get("send").click();
  await flush();

  const confirm = page.byId.get("confirm");
  assert.equal(confirm.disabled, false);
  confirm.click();
  confirm.click();
  await flush();

  assert.equal(
    page.calls.filter((call) => call.url === "/api/design/generate").length,
    1,
    "a double click must not generate twice",
  );
});

