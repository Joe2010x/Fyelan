const test = require("node:test");
const assert = require("node:assert/strict");

const frame = require("../scripts/game-frame.js");

/**
 * The one sandbox (D51), shared by the Studio and the public game page. These assertions guard the
 * security-relevant parts: the CSP, the opaque origin, and the message plumbing (only the frame's own
 * messages reach the page's callbacks).
 */

function fakeDoc() {
  const node = {
    id: "",
    className: "",
    attributes: {},
    listeners: {},
    parentNode: null,
    contentWindow: {
      messages: [],
      postMessage(message) {
        this.messages.push(message);
      },
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    getAttribute(name) {
      return this.attributes[name] ?? null;
    },
    addEventListener(type, handler) {
      this.listeners[type] = handler;
    },
  };
  return { createElement: () => node, node };
}

function fakeWin() {
  return {
    listeners: {},
    addEventListener(type, handler) {
      this.listeners[type] = handler;
    },
    removeEventListener(type) {
      delete this.listeners[type];
    },
  };
}

test("the shared document is the hardened sandbox", () => {
  assert.match(frame.DOCUMENT, /Content-Security-Policy/);
  assert.match(frame.DOCUMENT, /default-src 'none'/);
  assert.match(frame.DOCUMENT, /connect-src 'none'/);
  assert.match(frame.DOCUMENT, /script-src 'unsafe-inline' blob:/);
  assert.match(frame.DOCUMENT, /id="game-surface"/);
  assert.match(frame.DOCUMENT, /id="game-restart"/);
});

test("labels are the page's translations, with a stable key for each", () => {
  const labels = frame.labels((key) => ({ "pp.play.restart": "Again" }[key] || key));
  assert.equal(labels.restart, "Again");
  assert.equal(labels.tap, "pp.play.tap");
  assert.equal(labels.sudokuSolved, "pp.play.sudokuSolved");
});

test("start posts the engine only after the frame loads, then immediately", () => {
  const doc = fakeDoc();
  const win = fakeWin();
  const mount = frame.create(doc, win, { id: "f", className: "generated-frame", labels: { restart: "R" } });

  assert.equal(doc.node.id, "f");
  assert.equal(doc.node.className, "generated-frame");
  assert.equal(doc.node.attributes.sandbox, "allow-scripts");
  assert.equal(doc.node.attributes.srcdoc, frame.DOCUMENT);
  assert.equal(typeof win.listeners.message, "function");

  mount.start("code");
  assert.equal(doc.node.contentWindow.messages.length, 0, "nothing is posted before load");

  doc.node.listeners.load();
  assert.deepEqual(doc.node.contentWindow.messages[0], {
    type: "init",
    source: "code",
    labels: { restart: "R" },
  });

  mount.start("next");
  assert.equal(doc.node.contentWindow.messages[1].source, "next");

  mount.restart();
  mount.stop();
  assert.deepEqual(doc.node.contentWindow.messages[2], { type: "restart" });
  assert.deepEqual(doc.node.contentWindow.messages[3], { type: "stop" });

  mount.destroy();
  assert.equal(win.listeners.message, undefined, "destroy removes the listener");
  assert.deepEqual(doc.node.contentWindow.messages[4], { type: "stop" });
});

test("the ui kit source travels with init when the page loaded the kit (D62)", () => {
  const doc = fakeDoc();
  const win = fakeWin();
  win.FyelanPromptPlayUI = require("../promptplay/uikit.js");
  const mount = frame.create(doc, win, {});
  mount.start("code");
  doc.node.listeners.load();
  const init = doc.node.contentWindow.messages[0];
  assert.equal(init.type, "init");
  assert.equal(init.source, "code");
  assert.match(init.kit, /^export default \(/);
  assert.match(init.kit, /difficultyBar/);
  assert.match(frame.DOCUMENT, /data\.kit/);
  assert.match(frame.DOCUMENT, /mod\.mount\(document, window, data\.labels \|\| \{\}, ui\)/);
});

test("only the frame's own messages reach the callbacks", () => {
  const doc = fakeDoc();
  const win = fakeWin();
  const seen = [];
  frame.create(doc, win, {
    onReady: (data) => seen.push(`ready:${data.type}`),
    onError: (data) => seen.push(`error:${data.type}`),
  });

  win.listeners.message({ source: {}, data: { type: "ready" } });
  win.listeners.message({ source: doc.node.contentWindow, data: { type: "ready" } });
  win.listeners.message({ source: doc.node.contentWindow, data: { type: "error" } });
  assert.deepEqual(seen, ["ready:ready", "error:error"]);
});
