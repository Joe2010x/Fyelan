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
 *   - `restart()` must reset a finished match to a fresh, running one, hide the win/lose card and
 *     re-arm the frame loop (D66: the match is run out on the clock first, then restarted);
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
  // The real iframe document holds exactly the fixed shell (scripts/game-frame.js, D64): the three
  // legacy ids plus the platform chrome slots. The fake host mirrors it exactly (no #game-status),
  // and any getElementById for another id is recorded so a check can flag a control the engine
  // never built.
  const HOST_IDS = [
    "game-surface", "game-score", "game-restart",
    "pp-shell", "pp-top", "pp-difficulty", "pp-hud", "pp-footer", "pp-status", "pp-controls",
    "pp-overlay", "pp-overlay-title", "pp-overlay-detail", "pp-again",
  ];
  // D66: the two restart defects the smoke reports with their own code (errcodes.js shares them).
  const CODES = {
    RESTART_NOT_RESETTING: "restart_not_resetting",
    LOOP_NOT_REARMED: "loop_not_rearmed",
  };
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
        // A click fires on the node and bubbles to its ancestors, so an engine that delegates
        // (`board.addEventListener("click", (event) => event.target.closest("[data-cell]"))`) works
        // in the fake host exactly as it does in the frame; handlers that throw are the caller's.
        const event = {
          type: "click",
          target: this,
          currentTarget: this,
          defaultPrevented: false,
          propagationStopped: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this.propagationStopped = true; },
        };
        let node = this;
        while (node && !event.propagationStopped) {
          event.currentTarget = node;
          const handlers = (node.listeners && node.listeners.click ? node.listeners.click : []).slice();
          if (typeof node.onclick === "function") handlers.push(node.onclick);
          for (const handler of handlers) {
            try {
              handler(event);
            } catch {
              // a click handler that throws is reported by the caller's state comparison
            }
          }
          node = node.parentNode;
        }
      },
      focus() {},
      blur() {},
      getBoundingClientRect() {
        return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      },
      querySelector(selector) { return collectNodes(this).find((node) => node !== this && matchesSelector(node, selector)) || null; },
      querySelectorAll(selector) { return collectNodes(this).filter((node) => node !== this && matchesSelector(node, selector)); },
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

  /**
   * A small selector matcher: `tag`, `#id`, `.class` and `[attr]` / `[attr="value"]` parts, in any
   * order (no descendant combinators). Event delegation in a generated engine usually looks like
   * `event.target.closest("[data-cell]")`, so attribute selectors have to work in the fake host.
   */
  function matchesSelector(node, selector) {
    let rest = String(selector || "").trim();
    if (!rest || !node) return false;
    const head = rest.match(/^(?:([A-Za-z][\w-]*)|#([\w-]+)|\.([\w-]+))/);
    if (head) {
      if (head[1] && node.tagName !== head[1].toUpperCase()) return false;
      if (head[2] && node.id !== head[2]) return false;
      if (head[3] && !String(node.className || "").split(/\s+/).includes(head[3])) return false;
      rest = rest.slice(head[0].length);
    }
    while (rest) {
      const attribute = rest.match(/^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/);
      if (attribute) {
        const current = typeof node.getAttribute === "function" ? node.getAttribute(attribute[1]) : null;
        const wanted = attribute[2] !== undefined ? attribute[2] : attribute[3] !== undefined ? attribute[3] : attribute[4];
        if (current === null) return false;
        if (wanted !== undefined && current !== wanted) return false;
        rest = rest.slice(attribute[0].length);
        continue;
      }
      const cls = rest.match(/^\.([\w-]+)/);
      if (cls) {
        if (!String(node.className || "").split(/\s+/).includes(cls[1])) return false;
        rest = rest.slice(cls[0].length);
        continue;
      }
      return false; // an unsupported selector (e.g. a descendant combinator) never matches
    }
    return true;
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
    // The real iframe document (scripts/game-frame.js, D64) is the fixed shell: top bar with the
    // difficulty slot and the HUD (#game-score), the #game-surface stage, the footer with
    // #pp-status and #pp-controls (#game-restart), and the win/lose overlay. The fake host mirrors
    // it exactly so `ui.resolveChrome(doc)` reads the same nodes as in production, and it still
    // has no #game-status an engine could rely on in tests only.
    const shell = makeNode("div", document);
    shell.id = "pp-shell";
    shell.setAttribute("data-ui", "shell");
    const top = makeNode("header", document);
    top.id = "pp-top";
    top.setAttribute("data-region", "top");
    const difficulty = makeNode("div", document);
    difficulty.id = "pp-difficulty";
    difficulty.setAttribute("data-slot", "difficulty");
    const hud = makeNode("div", document);
    hud.id = "pp-hud";
    hud.setAttribute("data-slot", "hud");
    const score = makeNode("div", document);
    score.id = "game-score";
    score.setAttribute("data-ui", "hud");
    hud.append(score);
    top.append(difficulty, hud);
    const surface = makeNode("main", document);
    surface.id = "game-surface";
    surface.setAttribute("data-region", "stage");
    const footer = makeNode("footer", document);
    footer.id = "pp-footer";
    footer.setAttribute("data-region", "footer");
    const statusSlot = makeNode("div", document);
    statusSlot.id = "pp-status";
    statusSlot.setAttribute("data-slot", "status");
    const controls = makeNode("div", document);
    controls.id = "pp-controls";
    controls.setAttribute("data-slot", "controls");
    const restart = makeNode("button", document);
    restart.id = "game-restart";
    restart.setAttribute("type", "button");
    controls.append(restart);
    footer.append(statusSlot, controls);
    const overlay = makeNode("div", document);
    overlay.id = "pp-overlay";
    overlay.setAttribute("data-ui", "overlay");
    overlay.setAttribute("data-open", "false");
    overlay.setAttribute("hidden", "");
    overlay.hidden = true;
    const card = makeNode("div", document);
    card.className = "pp-overlay-card";
    card.setAttribute("class", "pp-overlay-card");
    const overlayTitle = makeNode("div", document);
    overlayTitle.id = "pp-overlay-title";
    const overlayDetail = makeNode("div", document);
    overlayDetail.id = "pp-overlay-detail";
    const again = makeNode("button", document);
    again.id = "pp-again";
    again.setAttribute("type", "button");
    card.append(overlayTitle, overlayDetail, again);
    overlay.append(card);
    shell.append(top, surface, footer, overlay);
    root.append(shell);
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
    return { document, window, root, shell, surface, score, restart, overlay, lookups, pending };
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
    const stats = { nodes: 0, pumped: 0, interactive: false, stopped: false, loop: false, ranOut: false };
    if (!engine || typeof engine.mount !== "function") {
      fail("engine.mount: not a function");
      return { ok: false, errors, details, stats };
    }
    const dom = makeDocument();
    const pending = dom.pending;
    const win = dom.window;

    // Whether the engine ever drives itself with requestAnimationFrame. A click-only engine has no
    // loop, so "the loop is running after restart()" is only required of an engine that has one.
    let sawLoop = false;
    let handle = null;
    try {
      // The 4th argument is the platform UI kit (D62); engines that ignore it keep working.
      handle = engine.mount(dom.document, win, {}, ui);
    } catch (error) {
      fail(`mount: ${String((error && error.message) || error)}`, error);
      return { ok: false, errors, details, stats };
    }
    if (pending.size > 0) sawLoop = true;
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

    // Frames run on one monotonic clock: `pump()` advances it 16.7 ms (a 60 Hz frame) and
    // `pump(timestamp)` runs the queued callbacks at an explicit time, so the smoke can also
    // fast-forward to the end of a match.
    let clock = 0;
    const pump = (timestamp) => {
      const queued = [...pending.values()];
      pending.clear();
      const at = typeof timestamp === "number" ? timestamp : clock + 16.7;
      clock = at;
      for (const callback of queued) {
        if (typeof callback !== "function") continue;
        try {
          callback(at);
          stats.pumped += 1;
        } catch (error) {
          fail(`frame: ${String((error && error.message) || error)}`, error);
          return false;
        }
      }
      if (pending.size > 0) sawLoop = true;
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

    // The click script (D63): only once the convention checks passed, so "the pad is hidden" is
    // known to be about a pad that exists. It clicks real nodes (given cell → editable cell → digit)
    // and pumps the frame loop between clicks, exactly as a player would.
    let scriptedClick = false;
    if (errors.length === 0 && typeof options.interact === "function") {
      const beforeState = safeState(handle);
      const beforeDom = snapshot(dom.root);
      let played = null;
      try {
        played = options.interact({
          engine,
          manifest,
          config: options.config || (engine && engine.config) || null,
          host: dom,
          handle,
          ui,
          pump,
        });
      } catch (error) {
        fail(`ui interaction: ${String((error && error.message) || error)}`, error);
      }
      const failures = played && Array.isArray(played.failures) ? played.failures : [];
      for (const failure of failures) {
        const label = failure.code ? `ui interaction [${failure.code}]: ${failure.message}` : `ui interaction: ${failure.message}`;
        fail(label, null, { code: failure.code || null, ...(failure.extra || {}) });
      }
      // Only a script that clicked real nodes and got a reaction counts as click coverage: a script
      // for another mechanic reports no failures without touching anything.
      scriptedClick = failures.length === 0
        && (safeState(handle) !== beforeState || snapshot(dom.root) !== beforeDom);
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
        // The D63 click script above already clicked real nodes and saw the game react, so the click
        // input is proven: probing one more node would only risk a false "inert" verdict on a game
        // whose first interactive node is a given cell or a control already in its default state.
        const target = scriptedClick ? null : firstInteractive(dom.surface) || (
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
        if (scriptedClick) stats.interactive = true;
        if (input === "click" && !stats.interactive) {
          fail("input: click input did not change game state or visible DOM");
        }
      }
    }

    // restart() (D66): the frame's restart button and the card's "Play again" both go through
    // handle.restart(), so a restart in the middle of an untouched match proves nothing. Run the
    // match out on the clock instead, restart it, and check both halves of the promise — the
    // finished match is gone, the win/lose card is hidden, and the loop is running again.
    if (errors.length === 0) {
      const finishedNow = () => {
        let snapshotState = null;
        try { snapshotState = handle.getState(); } catch { return false; }
        if (!snapshotState || typeof snapshotState !== "object") return false;
        if (snapshotState.won === true || snapshotState.over === true || snapshotState.finished === true) return true;
        return /^(over|ended|finished|gameover|game-over|lost|won|complete|timeup)$/i.test(
          String(snapshotState.phase || "").replace(/[^a-z]/gi, ""),
        );
      };
      let maxSeconds = 0;
      try {
        const first = handle.getState();
        maxSeconds = Number(first && first.maxSeconds) || 0;
      } catch {
        maxSeconds = 0;
      }
      if (!maxSeconds) {
        maxSeconds = Number(
          (options.config && options.config.maxSeconds)
          || (engine.config && engine.config.maxSeconds)
          || 0,
        );
      }
      // 50 ms a frame: the contract's step() clamps dt to 0.05, so this fast-forwards at the
      // replay's own cadence. A match ends on the clock, so `maxSeconds * 20` frames reach it;
      // a game that ends sooner (a top-out, a win, a loss) stops the loop and the pump with it.
      // The cap is 20 000 frames (a 1000-second match, measured at ~55 ms) — a flat 6000 capped
      // the run-out at 300 s, so a 15-minute match never finished and the check quietly passed.
      const budget = maxSeconds > 0 ? Math.min(Math.ceil(maxSeconds * 20) + 40, 20000) : 0;
      for (
        let index = 0;
        index < budget && pending.size > 0 && errors.length === 0 && !finishedNow();
        index += 1
      ) {
        if (!pump(clock + 50)) break;
      }
      stats.loop = sawLoop;
      const endedBeforeRestart = finishedNow();
      // Whether the match actually reached its end before restart(): a clockless engine, or one
      // whose budget ran out, only gets the "restart() must not kill a live loop" half of the check.
      stats.ranOut = endedBeforeRestart;
      try {
        handle.restart();
        pump();
      } catch (error) {
        fail(`restart: ${String((error && error.message) || error)}`, error);
      }
      if (errors.length === 0) {
        // The card is hidden by the kit's hideResult(); an engine that drives the overlay itself
        // gets the same verdict this way.
        const overlayOpen = Boolean(dom.overlay)
          && (dom.overlay.hidden === false || dom.overlay.getAttribute("data-open") === "true");
        if (finishedNow()) {
          fail(
            "restart: the game is still finished after restart() — reset the state to a fresh, running match (phase 'running', elapsed 0, a new board)",
            null,
            { code: CODES.RESTART_NOT_RESETTING },
          );
        } else if (sawLoop && pending.size === 0) {
          fail(
            `restart: the frame loop is not running after restart() — ${endedBeforeRestart ? "the finished match stopped it, so restart() must re-arm it" : "restart() cancelled it without requesting a new frame"} (cancelAnimationFrame(raf); last = null; raf = requestAnimationFrame(loop))`,
            null,
            { code: CODES.LOOP_NOT_REARMED },
          );
        } else if (overlayOpen) {
          fail(
            "restart: the win/lose card is still open after restart() — clear the result the same way a fresh match does (ui.shell's hideResult() runs when the state is no longer finished)",
            null,
            { code: CODES.RESTART_NOT_RESETTING },
          );
        }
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
        callback(clock + 16.7);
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

  return { run, makeDocument, parseStyle, HOST_IDS, CODES };
});
