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
 * It also reports (as stats, not failures) whether a click changed the state or the DOM, so a
 * "nothing responds" engine is visible in the report. Pure and dependency-free: it ships with the
 * contract inside the sandbox image and is unit-tested with plain fixtures.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayMountSmoke = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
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
      setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === "id") this.id = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
      },
      addEventListener(type, handler) {
        (this.listeners[type] = this.listeners[type] || []).push(handler);
      },
      removeEventListener() {},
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
      querySelector() { return null; },
      querySelectorAll() { return []; },
      contains(other) { return contains(this, other); },
      set innerHTML(value) { this._innerHTML = String(value || ""); },
      get innerHTML() { return this._innerHTML || ""; },
    };
    el.ownerDocument = document;
    return el;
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
    const document = {
      createElement(tag) { return makeNode(tag, document); },
      createTextNode(text) { return { nodeType: 3, textContent: String(text || "") }; },
      getElementById(id) { return findById(root, id); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener() {},
      removeEventListener() {},
      body: null,
      documentElement: null,
    };
    const root = makeNode("main", document);
    document.body = root;
    document.documentElement = root;
    // The elements the engine contract promises (promptplay/contract.js).
    const surface = makeNode("div", document);
    surface.id = "game-surface";
    const score = makeNode("div", document);
    score.id = "game-score";
    const restart = makeNode("button", document);
    restart.id = "game-restart";
    const status = makeNode("div", document);
    status.id = "game-status";
    root.append(surface, score, status, restart);
    return { document, root, surface, score, restart };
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
  function run(engine, manifest) {
    const errors = [];
    const details = [];
    const fail = (message, error) => {
      errors.push(message);
      details.push({ message, stack: error && error.stack ? String(error.stack) : null });
    };
    const stats = { nodes: 0, pumped: 0, interactive: false, stopped: false };
    if (!engine || typeof engine.mount !== "function") {
      fail("engine.mount: not a function");
      return { ok: false, errors, details, stats };
    }
    const dom = makeDocument();
    const pending = new Map();
    let nextFrameId = 1;
    const win = {
      requestAnimationFrame(callback) {
        const id = nextFrameId;
        nextFrameId += 1;
        pending.set(id, callback);
        return id;
      },
      cancelAnimationFrame(id) {
        pending.delete(id);
      },
      addEventListener() {},
      removeEventListener() {},
      document: dom.document,
      devicePixelRatio: 1,
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
      Math,
      Date,
    };

    let handle = null;
    try {
      handle = engine.mount(dom.document, win, {});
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

    // Interact: click something and see whether the state or the DOM reacts (reported, not failed).
    if (errors.length === 0) {
      const target = firstInteractive(dom.root);
      if (target) {
        const beforeState = safeState(handle);
        const beforeDom = snapshot(dom.root);
        try {
          target.click();
        } catch (error) {
          fail(`click: ${String((error && error.message) || error)}`, error);
        }
        pump();
        stats.interactive = safeState(handle) !== beforeState || snapshot(dom.root) !== beforeDom;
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

  return { run };
});
