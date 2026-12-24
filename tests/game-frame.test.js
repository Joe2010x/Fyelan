const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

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
  return {
    createElement: () => node,
    node,
    documentElement: {
      attributes: {},
      getAttribute(name) {
        return this.attributes[name] ?? null;
      },
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
    },
  };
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
  // D64: the shell/HUD/overlay labels, each backed by a pp.play.* key in every locale.
  for (const key of ["score", "time", "level", "best", "levelEasy", "levelMedium", "levelHard", "win", "lose", "timeUp", "playAgain"]) {
    assert.equal(labels[key], `pp.play.${key}`, key);
  }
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
    theme: "light",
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

test("the frame owns the fixed shell: top bar, stage, footer and overlay (D64)", () => {
  for (const id of [
    "pp-shell", "pp-top", "pp-difficulty", "pp-hud", "pp-footer", "pp-status", "pp-controls",
    "pp-overlay", "pp-overlay-title", "pp-overlay-detail", "pp-again",
  ]) {
    assert.ok(frame.DOCUMENT.includes(`id="${id}"`), `missing #${id} in the frame document`);
  }
  assert.match(frame.DOCUMENT, /data-region="top"/);
  assert.match(frame.DOCUMENT, /data-region="stage"/);
  assert.match(frame.DOCUMENT, /data-region="footer"/);
  assert.match(frame.DOCUMENT, /@keyframes pp-pop/);
  assert.match(frame.DOCUMENT, /prefers-reduced-motion: reduce/);
  assert.match(frame.DOCUMENT, /html\[data-theme="dark"\]/);
  assert.match(frame.DOCUMENT, /data\.type === 'theme'/);
  assert.ok(frame.DOCUMENT.indexOf('id="pp-shell"') < frame.DOCUMENT.indexOf('id="game-surface"'));
  assert.ok(frame.DOCUMENT.indexOf('id="game-surface"') < frame.DOCUMENT.indexOf('id="game-restart"'));
});

test("the --pp-* tokens mirror styles/main.css in light and dark (drift guard, D64)", () => {
  const mainCss = fs.readFileSync(path.join(__dirname, "..", "styles", "main.css"), "utf8");
  const tokens = (css, selector) => {
    const match = css.match(selector);
    assert.ok(match, `missing CSS block ${selector}`);
    const out = {};
    for (const part of match[1].split(";")) {
      const index = part.indexOf(":");
      if (index === -1) continue;
      const key = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      if (key.startsWith("--")) out[key] = value;
    }
    return out;
  };
  const siteLight = tokens(mainCss, /:root\s*\{([^}]*)\}/);
  const siteDark = tokens(mainCss, /\[data-theme="dark"\]\s*\{([^}]*)\}/);
  const frameLight = tokens(frame.DOCUMENT, /:root\{([^}]*)\}/);
  const frameDark = tokens(frame.DOCUMENT, /html\[data-theme="dark"\]\{([^}]*)\}/);
  assert.ok(Object.keys(frameLight).length >= 10, "the frame defines the --pp-* token set");
  for (const token of Object.keys(frameLight)) {
    assert.ok(token.startsWith("--pp-"), `${token} should be a --pp-* token`);
    const base = "--" + token.slice(5);
    assert.equal(frameLight[token], siteLight[base], `light ${token} drifted from main.css ${base}`);
  }
  for (const token of Object.keys(frameDark)) {
    const base = "--" + token.slice(5);
    assert.equal(frameDark[token], siteDark[base], `dark ${token} drifted from main.css ${base}`);
  }
  assert.deepEqual(Object.keys(frameLight).sort(), Object.keys(frameDark).sort(), "both themes define the same tokens");
});

test("the frame mirrors documentElement[data-theme] and posts theme changes (D64)", () => {
  const doc = fakeDoc();
  const win = fakeWin();
  const observers = [];
  win.MutationObserver = function (callback) {
    return {
      callback,
      observe(target, options) {
        this.target = target;
        this.options = options;
        observers.push(this);
      },
      disconnect() {
        this.disconnected = true;
      },
    };
  };
  doc.documentElement.setAttribute("data-theme", "dark");
  assert.equal(frame.themeOf(doc, win), "dark");
  assert.equal(frame.themeOf({}, win, "dark"), "dark");
  assert.equal(frame.themeOf({}, win), "light");

  const mount = frame.create(doc, win, { labels: {} });
  mount.start("code");
  doc.node.listeners.load();
  assert.equal(doc.node.contentWindow.messages[0].theme, "dark");
  assert.equal(observers.length, 1);
  assert.deepEqual(observers[0].options, { attributes: true, attributeFilter: ["data-theme"] });

  doc.documentElement.setAttribute("data-theme", "light");
  observers[0].callback();
  assert.deepEqual(doc.node.contentWindow.messages[1], { type: "theme", theme: "light" });
  observers[0].callback();
  assert.equal(doc.node.contentWindow.messages.length, 2, "an unchanged theme is not re-posted");

  mount.theme("dark");
  assert.deepEqual(doc.node.contentWindow.messages[2], { type: "theme", theme: "dark" });
  mount.destroy();
  assert.equal(observers[0].disconnected, true, "destroy disconnects the theme observer");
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
