/**
 * The mount smoke (D59): run a generated engine's `mount()` against a tiny fake DOM inside the
 * sandbox and check the things the pure-verb replay cannot see.
 *
 * The canonical replay (`contract.replayCompiled`) only calls the pure verbs. It never runs
 * `mount`, so an engine that is fine on paper can still be a bad game: the old reference shape
 * rebuilt its whole DOM on every animation frame, and a model that copied it produced a grid that
 * threw away clicks and flickered — and still passed every check. This module mounts the engine in
 * a minimal document, pumps a few frames, and fails on the concrete defects:
 *
 *   - `mount` must return `{ getState, restart, stop }` and must not throw;
 *   - the frame loop must not throw;
 *   - the rendered nodes must survive the frames (a node present after the first frame is still
 *     attached three frames later — i.e. the engine updates its nodes instead of re-creating them);
 *   - `stop()` must stop the frame loop from scheduling more frames.
 *
 * For declared click/keyboard inputs it also drives the input and rejects a game that does not
 * respond, so a rendered but inert game cannot pass as runnable. Pure and dependency-free: it ships with the
 * contract inside the sandbox image and is unit-tested with plain fixtures.
 */
(function (root, factory) {
  const defaultUi = typeof module !== "undefined" ? require("./uikit.js") : root && root.FyelanPromptPlayUI;
  const api = factory(defaultUi);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayMountSmoke = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (defaultUi) {
  // The real iframe document holds exactly these three elements (scripts/game-frame.js). The
  // fake host must match it exactly: no extra #game-status, and any getElementById for another id
  // is recorded so a check can flag a control the engine never built.
  const HOST_IDS = ["game-surface", "game-score", "game-restart"];

  function makeNode(tag, document) {
    const el = {
      tagName: String(tag || "div").toUpperCase(),
      nodeType: 1,
      id: "",
      className: "",
      textContent: "",
      value: "",
      hidden: false,
      disabled: false,
      children: [],
      parentNode: null,
      style: {},
      attributes: {},
      listeners: {},
      dataset: {},
      offsetLeft: 0,
      offsetTop: 0,
      offsetWidth: 0,
      offsetHeight: 0,
      clientWidth: 0,
      clientHeight: 0,
      get parentElement() { return this.parentNode || null; },
      get firstChild() { return this.children[0] || null; },
      get lastChild() { return this.children[this.children.length - 1] || null; },
      get innerText() { return this.textContent; },
      set innerText(value) { this.textContent = String(value || ""); },
      setAttribute(name, value) {
        const key = String(name);
        this.attributes[key] = String(value);
        if (key === "id") this.id = String(value);
        if (key === "class") this.className = String(value);
        if (key === "hidden") this.hidden = true;
        if (key.startsWith("data-")) {
          const prop = key.slice(5).replace(/-([a-z])/g, (match, letter) => letter.toUpperCase());
          this.dataset[prop] = String(value);
        }
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
      },
      removeAttribute(name) { delete this.attributes[String(name)]; },
      hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, String(name)); },
      addEventListener(type, handler) {
        (this.listeners[type] = this.listeners[type] || []).push(handler);
      },
      removeEventListener(type, handler) {
        const list = this.listeners[type] || [];
        const index = list.indexOf(handler);
        if (index !== -1) list.splice(index, 1);
      },
      append(...nodes) {
        for (const child of nodes) {
          if (!child || typeof child !== "object") continue;
          if (child.parentNode && child.parentNode.removeChild) child.parentNode.removeChild(child);
          child.parentNode = this;
          this.children.push(child);
        }
      },
      appendChild(child) {
        this.append(child);
        return child;
      },
      insertBefore(child, reference) {
        if (!child || typeof child !== "object") return child;
        if (child.parentNode && child.parentNode.removeChild) child.parentNode.removeChild(child);
        child.parentNode = this;
        const index = this.children.indexOf(reference);
        if (index === -1) this.children.push(child);
        else this.children.splice(index, 0, child);
        return child;
      },
      removeChild(child) {
        const index = this.children.indexOf(child);
        if (index !== -1) this.children.splice(index, 1);
        if (child) child.parentNode = null;
        return child;
      },
      replaceChildren(...nodes) {
        for (const child of this.children) child.parentNode = null;
        this.children = [];
        this.append(...nodes);
      },
      remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
      },
      click() {
        (this.listeners.click || []).slice().forEach((handler) => {
          try {
            handler({ type: "click", preventDefault() {}, stopPropagation() {} });
          } catch {
            // a click handler that throws is reported by the caller's state comparison
          }
        });
      },
      focus() {},
      blur() {},
      getBoundingClientRect() {
        return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      matches(selector) { return matchesSelector(this, selector); },
      closest(selector) {
        let node = this;
        while (node && node.nodeType === 1) {
          if (matchesSelector(node, selector)) return node;
          node = node.parentNode;
        }
        return null;
      },
      contains(other) { return contains(this, other); },
      set innerHTML(value) { this._innerHTML = String(value || ""); },
      get innerHTML() { return this._innerHTML || ""; },
    };
    el.classList = {
      add(...names) {
        const set = new Set(String(el.className || "").split(/\s+/).filter(Boolean));
        names.forEach((name) => set.add(String(name)));
        el.className = [...set].join(" ");
      },
      remove(...names) {
        const drop = new Set(names.map(String));
        el.className = String(el.className || "").split(/\s+/).filter((name) => name && !drop.has(name)).join(" ");
      },
      contains(name) { return String(el.className || "").split(/\s+/).includes(String(name)); },
      toggle(name, force) {
        const on = force === undefined ? !el.classList.contains(name) : Boolean(force);
        if (on) el.classList.add(name);
        else el.classList.remove(name);
        return on;
      },
      replace(from, to) {
        if (!el.classList.contains(from)) return false;
        el.classList.remove(from);
        el.classList.add(to);
        return true;
      },
    };
    el.ownerDocument = document;
    return el;
  }

  function matchesSelector(node, selector) {
    const value = String(selector || "").trim();
    if (!value) return false;
    if (value.startsWith("#")) return node.id === value.slice(1);
    if (value.startsWith(".")) return String(node.className || "").split(/\s+/).includes(value.slice(1));
    return node.tagName === value.toUpperCase();
  }

  function contains(node, target) {
    if (!node || !target) return false;
    if (node === target) return true;
    for (const child of node.children || []) {
      if (contains(child, target)) return true;
    }
    return false;
  }

  function makeDocument() {
    const lookups = [];
    const documentListeners = new Map();
    const addListener = (listeners, type, callback) => {
      if (typeof callback !== "function") return;
      const key = String(type);
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(callback);
    };
    const removeListener = (listeners, type, callback) => {
      const entries = listeners.get(String(type));
      if (entries) entries.delete(callback);
    };
    const dispatch = (listeners, event) => {
      if (!event || !event.type) return;
      for (const callback of [...(listeners.get(String(event.type)) || [])]) callback(event);
    };
    const document = {
      createElement(tag) { return makeNode(tag, document); },
      createElementNS(namespace, tag) { return makeNode(tag, document); },
      createTextNode(text) { return { nodeType: 3, textContent: String(text || "") }; },
      getElementById(id) {
        const node = findById(root, id);
        lookups.push({ id: String(id), found: Boolean(node) });
        return node;
      },
      querySelector(selector) {
        const value = String(selector || "").trim();
        if (value.startsWith("#")) return document.getElementById(value.slice(1));
        return null;
      },
      querySelectorAll() { return []; },
      addEventListener(type, callback) { addListener(documentListeners, type, callback); },
      removeEventListener(type, callback) { removeListener(documentListeners, type, callback); },
      body: null,
      documentElement: null,
    };
    const root = makeNode("main", document);
    document.body = root;
    document.documentElement = root;
    // The real iframe document has exactly these three elements (scripts/game-frame.js); the fake
    // host must match it, not add a fourth (#game-status) the engine could rely on in tests only.
    const surface = makeNode("div", document);
    surface.id = "game-surface";
    const score = makeNode("div", document);
    score.id = "game-score";
    const restart = makeNode("button", document);
    restart.id = "game-restart";
    root.append(surface, score, restart);
    let nextFrameId = 1;
    const pending = new Map();
    const windowListeners = new Map();
    const window = {
      requestAnimationFrame(callback) {
        const id = nextFrameId;
        nextFrameId += 1;
        pending.set(id, callback);
        return id;
      },
      cancelAnimationFrame(id) { pending.delete(id); },
      addEventListener(type, callback) { addListener(windowListeners, type, callback); },
      removeEventListener(type, callback) { removeListener(windowListeners, type, callback); },
      dispatchEvent(event) { dispatch(windowListeners, event); return true; },
      document,
      devicePixelRatio: 1,
      innerWidth: 800,
      innerHeight: 600,
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
      getComputedStyle(node) {
        const css = parseStyle(node);
        return {
          getPropertyValue(name) { return css[String(name).toLowerCase()] || ""; },
          width: "0px",
          height: "0px",
        };
      },
      Math,
      Date,
    };
    document.dispatchEvent = (event) => { dispatch(documentListeners, event); return true; };
    return { document, window, root, surface, score, restart, lookups, pending };
  }

  /** The effective inline CSS of a node: the style attribute merged with style-object properties. */
  function parseStyle(node) {
    const css = {};
    if (!node) return css;
    const attr = node.getAttribute ? node.getAttribute("style") : null;
    if (attr) {
      for (const part of String(attr).split(";")) {
        const index = part.indexOf(":");
        if (index === -1) continue;
        const key = part.slice(0, index).trim().toLowerCase();
        const value = part.slice(index + 1).trim();
        if (key) css[key] = value;
      }
    }
    const style = node.style || {};
    for (const key of Object.keys(style)) {
      if (key === "cssText") continue;
      const value = style[key];
      if (typeof value === "string" && value.trim() !== "") css[key.toLowerCase()] = value.trim();
    }
    return css;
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

  function collectNodes(node, out = []) {
    if (!node || out.length > 600) return out;
    out.push(node);
    for (const child of node.children || []) collectNodes(child, out);
    return out;
  }

  /** A text snapshot of the tree, to see whether an interaction changed anything visible. */
  function snapshot(node) {
    return collectNodes(node)
      .map((entry) => `${entry.id || ""}|${entry.textContent || ""}|${JSON.stringify(entry.attributes || {})}|${JSON.stringify(entry.style || {})}`)
      .join("\n");
  }

  function firstInteractive(root) {
    return collectNodes(root).find((node) => node !== root && (
      node.tagName === "BUTTON" ||
      (node.listeners && node.listeners.click && node.listeners.click.length > 0)
    )) || null;
  }

  function safeState(handle) {
    try {
      return JSON.stringify(handle.getState());
    } catch {
      return "";
    }
  }

  /**
   * Mount `engine`, pump frames and check the smoke properties. Returns
   * `{ ok, errors, stats: { nodes, pumped, interactive, stopped } }`.
   */
  function run(engine, manifest, options = {}) {
    const ui = options.ui || defaultUi || null;
    const errors = [];
    const details = [];
    const fail = (message, error, extra) => {
      errors.push(message);
      details.push({ message, stack: error && error.stack ? String(error.stack) : null, ...(extra || {}) });
    };
    const stats = { nodes: 0, pumped: 0, interactive: false, stopped: false };
    if (!engine || typeof engine.mount !== "function") {
      fail("engine.mount: not a function");
      return { ok: false, errors, details, stats };
    }
    const dom = makeDocument();
    const pending = dom.pending;
    const win = dom.window;

    let handle = null;
    try {
      // The 4th argument is the platform UI kit (D62); engines that ignore it keep working.
      handle = engine.mount(dom.document, win, {}, ui);
    } catch (error) {
      fail(`mount: ${String((error && error.message) || error)}`, error);
      return { ok: false, errors, details, stats };
    }
    if (!handle || typeof handle !== "object") {
      fail("mount: must return { getState, restart, stop }");
      return { ok: false, errors, details, stats };
    }
    for (const name of ["getState", "restart", "stop"]) {
      if (typeof handle[name] !== "function") fail(`mount: ${name}() is not a function`);
    }
    if (typeof handle.stop !== "function") {
      stats.nodes = collectNodes(dom.root).length;
      return { ok: false, errors, details, stats };
    }

    const pump = () => {
      const queued = [...pending.values()];
      pending.clear();
      for (const callback of queued) {
        if (typeof callback !== "function") continue;
        try {
          callback(16.7 + stats.pumped * 16.7);
          stats.pumped += 1;
        } catch (error) {
          fail(`frame: ${String((error && error.message) || error)}`, error);
          return false;
        }
      }
      return true;
    };

    // Warm-up: a mount may build its DOM lazily on the first frame.
    if (pump()) {
      const probe = dom.surface.children[0] || firstInteractive(dom.root);
      for (let index = 0; index < 3 && errors.length === 0; index += 1) {
        if (!pump()) break;
      }
      stats.nodes = collectNodes(dom.root).length;
      if (probe && !contains(dom.root, probe)) {
        fail("mount: the rendered nodes were replaced between frames — build the DOM once and update the nodes instead of re-creating them every frame");
      }
    }

    // Deterministic convention checks (uichecks, D62) run BEFORE any synthetic click, so
    // "the pad is hidden initially" is still true when they inspect the DOM.
    if (errors.length === 0 && typeof options.checks === "function") {
      let checked = null;
      try {
        checked = options.checks({
          engine,
          manifest,
          config: options.config || (engine && engine.config) || null,
          host: dom,
          handle,
          ui,
        });
      } catch (error) {
        fail(`ui check: ${String((error && error.message) || error)}`, error);
      }
      for (const failure of (checked && Array.isArray(checked.failures) ? checked.failures : [])) {
        const label = failure.code ? `ui check [${failure.code}]: ${failure.message}` : `ui check: ${failure.message}`;
        fail(label, null, { code: failure.code || null, ...(failure.extra || {}) });
      }
    }

    // Exercise the declared input mode. A game with click/keyboard input but no response should not
    // be marked runnable merely because mount() returned a handle and drew some nodes.
    if (errors.length === 0) {
      const input = String((options.config && options.config.input) || (engine.config && engine.config.input) || "").toLowerCase();
      if (input === "keyboard") {
        const beforeState = safeState(handle);
        const beforeDom = snapshot(dom.root);
        const keys = ["ArrowRight", "ArrowUp", "Space", "Enter", " ", "w", "a", "s", "d"];
        for (const key of keys) {
          const event = { type: "keydown", key, code: key === " " ? "Space" : key, preventDefault() {}, stopPropagation() {} };
          try {
            dom.document.dispatchEvent(event);
            dom.window.dispatchEvent(event);
          } catch (error) {
            fail(`keyboard input: ${String((error && error.message) || error)}`, error);
            break;
          }
          if (safeState(handle) !== beforeState || snapshot(dom.root) !== beforeDom) break;
        }
        stats.interactive = safeState(handle) !== beforeState || snapshot(dom.root) !== beforeDom;
        if (!stats.interactive) fail("input: keyboard input did not change game state or visible DOM");
      } else {
        const target = firstInteractive(dom.surface) || (
          dom.surface.listeners && dom.surface.listeners.click && dom.surface.listeners.click.length > 0
            ? dom.surface
            : null
        );
        if (target) {
          const beforeState = safeState(handle);
          const beforeDom = snapshot(dom.root);
          try {
            target.click();
          } catch (error) {
            fail(`click: ${String((error && error.message) || error)}`, error);
          }
          stats.interactive = safeState(handle) !== beforeState || snapshot(dom.root) !== beforeDom;
        }
        if (input === "click" && !stats.interactive) {
          fail("input: click input did not change game state or visible DOM");
        }
      }
    }

    // restart() must be safe to call and must not throw.
    if (errors.length === 0) {
      try {
        handle.restart();
        pump();
      } catch (error) {
        fail(`restart: ${String((error && error.message) || error)}`, error);
      }
    }

    // stop() must end the frame loop: running whatever was still queued must not schedule more.
    try {
      handle.stop();
    } catch (error) {
      fail(`stop: ${String((error && error.message) || error)}`, error);
    }
    const leftover = [...pending.values()];
    pending.clear();
    for (const callback of leftover) {
      if (typeof callback !== "function") continue;
      try {
        callback(16.7 + stats.pumped * 16.7);
      } catch {
        // a frame that runs after stop is the engine's problem, reported below if it re-schedules
      }
    }
    stats.stopped = pending.size === 0;
    if (!stats.stopped) {
      fail("mount: stop() did not stop the frame loop — it requested another frame after stopping");
    }

    return { ok: errors.length === 0, errors, details, stats };
  }

  return { run, makeDocument, parseStyle, HOST_IDS };
});
