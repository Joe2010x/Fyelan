/**
 * The platform UI kit (D62): trusted, pre-tested DOM helpers for generated engines.
 *
 * Generated games used to hand-write every node and inline CSS from a prose brief, which is how
 * 3×3 group borders, floating digit pads and top difficulty selectors kept coming back wrong (and
 * how an engine ended up querying host ids that do not exist). The kit ships with the iframe
 * (scripts/game-frame.js injects this factory) and with the sandbox (`sandbox/runner.mjs` loads it
 * for mount smoke + convention checks), so the browser and the tests run the same code.
 *
 * `mount(doc, win, labels, ui)` receives this module's object as its 4th argument. The factory is
 * self-contained (no outer references) because the frame receives `String(factory)()` as a module.
 *
 * UMD; depends on nothing.
 */
(function (root, factory) {
  const api = factory();
  api.factory = factory;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayUI = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function fyelanUIKit() {
  const VERSION = "2.0.0";
  // D64: the frame-owned chrome (scripts/game-frame.js). `resolveChrome` reads these ids when the
  // document has a #pp-shell (Option A); `buildRegions` constructs the identical structure when it
  // does not (Option B: cached/old frame, unit tests). Both return the same shape, so the switch
  // between the two options is not observable to an engine.
  const CHROME_IDS = {
    root: "pp-shell",
    top: "pp-top",
    difficultySlot: "pp-difficulty",
    hudSlot: "pp-hud",
    stage: "game-surface",
    footer: "pp-footer",
    statusSlot: "pp-status",
    controlsSlot: "pp-controls",
    restartButton: "game-restart",
    overlay: "pp-overlay",
    overlayTitle: "pp-overlay-title",
    overlayDetail: "pp-overlay-detail",
    againButton: "pp-again",
  };
  const chromeCache = typeof WeakMap === "function" ? new WeakMap() : null;

  function make(doc, tag) {
    return doc.createElement(tag);
  }

  function setStyle(node, css) {
    if (!node) return;
    if (node.setAttribute) node.setAttribute("style", css);
    try { node.style.cssText = css; } catch (error) { /* plain style objects */ }
  }

  function styleMap(node) {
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

  function byId(doc, id) {
    try {
      return doc && typeof doc.getElementById === "function" ? doc.getElementById(id) : null;
    } catch (error) {
      return null;
    }
  }

  function identify(node, id) {
    if (!node) return node;
    node.id = id;
    if (typeof node.setAttribute === "function") node.setAttribute("id", id);
    return node;
  }

  function appendTo(parent, child) {
    if (!parent || !child) return child;
    if (typeof parent.append === "function") parent.append(child);
    else if (typeof parent.appendChild === "function") parent.appendChild(child);
    return child;
  }

  function clearNode(node) {
    if (!node) return;
    if (typeof node.replaceChildren === "function") node.replaceChildren();
    else if (typeof node.removeChild === "function") {
      while (node.firstChild) node.removeChild(node.firstChild);
    } else node.textContent = "";
  }

  /** The overlay's fixed card: title, detail and the Play again button (frame id, or built here). */
  function buildOverlay(doc) {
    const overlay = identify(make(doc, "div"), CHROME_IDS.overlay);
    overlay.setAttribute("data-ui", "overlay");
    overlay.setAttribute("data-open", "false");
    overlay.setAttribute("hidden", "");
    overlay.hidden = true;
    const card = make(doc, "div");
    card.className = "pp-overlay-card";
    card.setAttribute("class", "pp-overlay-card");
    const title = identify(make(doc, "div"), CHROME_IDS.overlayTitle);
    const detail = identify(make(doc, "div"), CHROME_IDS.overlayDetail);
    const again = identify(make(doc, "button"), CHROME_IDS.againButton);
    again.setAttribute("type", "button");
    again.textContent = "Play again";
    appendTo(card, title);
    appendTo(card, detail);
    appendTo(card, again);
    appendTo(overlay, card);
    return overlay;
  }

  /**
   * Option B: construct the same chrome the frame provides (D64) inside `doc`. The structure, ids
   * and data attributes are identical to scripts/game-frame.js. Existing #game-surface /
   * #game-score / #game-restart nodes are reused and moved into the shell, so a legacy document
   * upgraded this way keeps the nodes its engine already holds.
   */
  function buildRegions(doc) {
    if (!doc) return null;
    const shell = identify(make(doc, "div"), CHROME_IDS.root);
    shell.setAttribute("data-ui", "shell");
    const top = identify(make(doc, "header"), CHROME_IDS.top);
    top.setAttribute("data-region", "top");
    const difficultySlot = identify(make(doc, "div"), CHROME_IDS.difficultySlot);
    difficultySlot.setAttribute("data-slot", "difficulty");
    const hudSlot = identify(make(doc, "div"), CHROME_IDS.hudSlot);
    hudSlot.setAttribute("data-slot", "hud");
    const score = byId(doc, "game-score") || identify(make(doc, "div"), "game-score");
    score.setAttribute("data-ui", "hud");
    appendTo(hudSlot, score);
    appendTo(top, difficultySlot);
    appendTo(top, hudSlot);
    const stage = byId(doc, CHROME_IDS.stage) || identify(make(doc, "main"), CHROME_IDS.stage);
    stage.setAttribute("data-region", "stage");
    const footer = identify(make(doc, "footer"), CHROME_IDS.footer);
    footer.setAttribute("data-region", "footer");
    const statusSlot = identify(make(doc, "div"), CHROME_IDS.statusSlot);
    statusSlot.setAttribute("data-slot", "status");
    const controlsSlot = identify(make(doc, "div"), CHROME_IDS.controlsSlot);
    controlsSlot.setAttribute("data-slot", "controls");
    const existingRestart = byId(doc, CHROME_IDS.restartButton);
    const restartButton = existingRestart || identify(make(doc, "button"), CHROME_IDS.restartButton);
    if (!existingRestart) {
      restartButton.setAttribute("type", "button");
      restartButton.textContent = "Restart";
    }
    appendTo(controlsSlot, restartButton);
    appendTo(footer, statusSlot);
    appendTo(footer, controlsSlot);
    const overlay = byId(doc, CHROME_IDS.overlay) || buildOverlay(doc);
    appendTo(shell, top);
    appendTo(shell, stage);
    appendTo(shell, footer);
    appendTo(shell, overlay);
    const host = doc.body || doc.documentElement;
    if (host && typeof host.append === "function") host.append(shell);
    else if (host && typeof host.appendChild === "function") host.appendChild(shell);
    return readChrome(doc, shell);
  }

  function readChrome(doc, shell) {
    return {
      root: shell,
      top: byId(doc, CHROME_IDS.top) || null,
      difficultySlot: byId(doc, CHROME_IDS.difficultySlot) || null,
      hudSlot: byId(doc, CHROME_IDS.hudSlot) || null,
      stage: byId(doc, CHROME_IDS.stage) || null,
      footer: byId(doc, CHROME_IDS.footer) || null,
      statusSlot: byId(doc, CHROME_IDS.statusSlot) || null,
      controlsSlot: byId(doc, CHROME_IDS.controlsSlot) || null,
      restartButton: byId(doc, CHROME_IDS.restartButton) || null,
      overlay: byId(doc, CHROME_IDS.overlay) || null,
    };
  }

  /**
   * The layout adapter (D64): reads the frame-owned chrome when the document has `#pp-shell`
   * (Option A — the real frame), else builds the identical regions with `buildRegions` (Option B,
   * cached per document). Returns `{ root, top, difficultySlot, hudSlot, stage, footer,
   * statusSlot, controlsSlot, restartButton, overlay }` either way.
   */
  function resolveChrome(doc) {
    if (!doc) return null;
    if (chromeCache && chromeCache.has(doc)) {
      const cached = chromeCache.get(doc);
      if (cached) return cached;
    }
    const shell = byId(doc, CHROME_IDS.root);
    const chrome = shell ? readChrome(doc, shell) : buildRegions(doc);
    if (chromeCache && chrome) chromeCache.set(doc, chrome);
    return chrome;
  }

  /**
   * A grouped board grid. When groupCols/groupRows are larger than 1×1, every box edge gets a
   * `groupBorderPx` border and the other cell edges stay thin — the exact rule the conventions
   * state, implemented once here instead of being re-derived by every generated engine.
   * Returns `{ root, cells, rows, cols, groupCols, groupRows }`; cells are in row-major order
   * and carry `data-cell="x,y"`, `data-gx`, `data-gy` for deterministic checks.
   */
  function grid(options) {
    const opts = options || {};
    const doc = opts.doc;
    const rows = Math.max(1, Number(opts.rows) || 1);
    const cols = Math.max(1, Number(opts.cols) || 1);
    const groupCols = Math.max(1, Number(opts.groupCols) || cols);
    const groupRows = Math.max(1, Number(opts.groupRows) || rows);
    const cellPx = Math.max(8, Number(opts.cellPx) || 32);
    const gapPx = Math.max(0, Number(opts.gapPx));
    const groupBorderPx = Math.max(1, Number(opts.groupBorderPx) || 2);
    const shaded = opts.shade === true;
    // D64: colours come from the frame's --pp-* tokens (scripts/game-frame.js) with the old literals
    // as fallbacks, so the board follows the page theme instead of forcing white cells in dark mode.
    const thick = groupBorderPx + "px solid var(--pp-text, #172033)";
    const thin = "1px solid var(--pp-border, rgba(0,0,0,.2))";
    const root = make(doc, "div");
    if (opts.id && root.setAttribute) root.setAttribute("id", String(opts.id));
    root.setAttribute("data-ui", "grid");
    setStyle(
      root,
      "display:grid;grid-template-columns:repeat(" + cols + "," + cellPx + "px);gap:" + (Number.isFinite(gapPx) ? gapPx : 2) + "px;" +
        "justify-content:center;align-content:start;position:relative;max-width:" + Math.max(cellPx * cols, Number(opts.maxWidthPx) || cols * cellPx) + "px;",
    );
    const cells = [];
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const node = make(doc, "button");
        node.setAttribute("type", "button");
        node.setAttribute("data-cell", x + "," + y);
        node.setAttribute("data-gx", String(Math.floor(x / groupCols)));
        node.setAttribute("data-gy", String(Math.floor(y / groupRows)));
        const top = y > 0 && y % groupRows === 0 ? thick : thin;
        const bottom = y < rows - 1 && (y + 1) % groupRows === 0 ? thick : thin;
        const left = x > 0 && x % groupCols === 0 ? thick : thin;
        const right = x < cols - 1 && (x + 1) % groupCols === 0 ? thick : thin;
        const shadeOn = shaded && (Math.floor(x / groupCols) + Math.floor(y / groupRows)) % 2 === 1;
        if (shadeOn) node.setAttribute("data-shade", "1");
        setStyle(
          node,
          "padding:0;margin:0;width:" + cellPx + "px;height:" + cellPx + "px;box-sizing:border-box;" +
            "font:inherit;cursor:pointer;background:" + (shadeOn ? "var(--pp-bg-muted, #f1f1f1)" : "var(--pp-bg-elevated, #ffffff)") + ";color:inherit;" +
            "border-top:" + top + ";border-right:" + right + ";border-bottom:" + bottom + ";border-left:" + left + ";",
        );
        if (typeof opts.onCell === "function") {
          node.addEventListener("click", (function (cx, cy, nodeRef) {
            return function () { opts.onCell(cx, cy, nodeRef); };
          })(x, y, node));
        }
        root.appendChild(node);
        cells.push(node);
      }
    }
    return { root, cells, rows, cols, groupCols, groupRows };
  }

  /** The translated label for a level: labels.levelEasy / labels.easy / the raw level name. */
  function levelText(level, labels) {
    const raw = String(level);
    if (!labels) return raw;
    const key = "level" + raw.charAt(0).toUpperCase() + raw.slice(1);
    return labels[key] || labels[raw] || raw;
  }

  /**
   * The difficulty selector: one button per level with `data-level` (the value always stays the raw
   * level; only the visible text is translated through `labels`). Pass `root` to render into the
   * frame's `#pp-difficulty` slot (it is cleared first) instead of creating a new node.
   */
  function difficultyBar(options) {
    const opts = options || {};
    const doc = opts.doc;
    const levels = Array.isArray(opts.levels) ? opts.levels.slice() : [];
    const labels = opts.labels || null;
    const intoRoot = Boolean(opts.root && typeof opts.root === "object");
    const root = intoRoot ? opts.root : make(doc, "div");
    if (intoRoot) clearNode(root);
    root.setAttribute("data-ui", "difficulty");
    setStyle(root, "display:flex;gap:6px;justify-content:center;flex-wrap:wrap;margin-bottom:6px;");
    const buttons = [];
    levels.forEach(function (level) {
      const button = make(doc, "button");
      button.setAttribute("type", "button");
      button.setAttribute("data-level", String(level));
      button.textContent = levelText(level, labels);
      setStyle(
        button,
        "padding:.25rem .6rem;border:1px solid var(--pp-border, currentColor);border-radius:.4rem;background:transparent;" +
          "color:inherit;font:inherit;cursor:pointer;",
      );
      button.addEventListener("click", function () {
        buttons.forEach(function (entry) {
          entry.setAttribute("aria-pressed", entry === button ? "true" : "false");
        });
        if (typeof opts.onChange === "function") opts.onChange(String(level));
      });
      root.appendChild(button);
      buttons.push(button);
    });
    function setValue(level) {
      buttons.forEach(function (entry) {
        entry.setAttribute("aria-pressed", entry.getAttribute("data-level") === String(level) ? "true" : "false");
      });
    }
    if (opts.value !== undefined) setValue(opts.value);
    return { root, buttons, setValue };
  }

  /**
   * A square digit pad that floats below an anchor cell: hidden by default, `show(anchor)` opens it
   * under the anchor (position relative to the popover's parent), `hide()` closes it. Buttons carry
   * `data-digit` (erase carries `data-erase`).
   */
  function popover(options) {
    const opts = options || {};
    const doc = opts.doc;
    const digits = Array.isArray(opts.digits) && opts.digits.length > 0
      ? opts.digits.slice()
      : [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const base = "position:absolute;z-index:10;display:grid;grid-template-columns:repeat(3,auto);gap:4px;" +
      "padding:4px;background:var(--pp-bg-elevated, #ffffff);border:1px solid var(--pp-border, rgba(0,0,0,.7));border-radius:6px;" +
      "box-shadow:var(--pp-shadow-md, 0 2px 10px rgba(0,0,0,.25));";
    const root = make(doc, "div");
    root.setAttribute("data-ui", "popover");
    const buttons = [];
    digits.forEach(function (digit) {
      const button = make(doc, "button");
      button.setAttribute("type", "button");
      button.setAttribute("data-digit", String(digit));
      button.textContent = String(digit);
      setStyle(button, "width:32px;height:32px;padding:0;border:1px solid var(--pp-border, rgba(0,0,0,.25));border-radius:4px;background:transparent;color:inherit;font:inherit;cursor:pointer;");
      button.addEventListener("click", function () {
        if (typeof opts.onDigit === "function") opts.onDigit(String(digit));
      });
      root.appendChild(button);
      buttons.push(button);
    });
    if (opts.erase !== false) {
      const erase = make(doc, "button");
      erase.setAttribute("type", "button");
      erase.setAttribute("data-erase", "1");
      erase.textContent = "✕";
      setStyle(erase, "width:32px;height:32px;padding:0;border:1px solid var(--pp-border, rgba(0,0,0,.25));border-radius:4px;background:transparent;color:inherit;font:inherit;cursor:pointer;");
      erase.addEventListener("click", function () {
        if (typeof opts.onErase === "function") opts.onErase();
      });
      root.appendChild(erase);
      buttons.push(erase);
    }
    let open = false;
    function hide() {
      open = false;
      root.setAttribute("data-open", "false");
      if (root.style) root.style.display = "none";
      setStyle(root, base + "display:none;");
    }
    function show(anchor) {
      let left = 0;
      let top = 0;
      try {
        const parentNode = root.parentNode;
        const anchorRect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
        const parentRect = parentNode && parentNode.getBoundingClientRect ? parentNode.getBoundingClientRect() : null;
        if (anchorRect && parentRect) {
          left = Math.round(anchorRect.left - parentRect.left);
          top = Math.round(anchorRect.bottom - parentRect.top + 4);
        } else if (anchor) {
          left = Number(anchor.offsetLeft) || 0;
          top = (Number(anchor.offsetTop) || 0) + (Number(anchor.offsetHeight) || 0) + 4;
        }
      } catch (error) {
        left = 0;
        top = 0;
      }
      open = true;
      root.setAttribute("data-open", "true");
      if (root.style) root.style.display = "grid";
      setStyle(root, base + "display:grid;left:" + left + "px;top:" + top + "px;");
    }
    hide();
    return { root, buttons, show, hide, isOpen: function () { return open; } };
  }


  /**
   * A status line for win/lose/time messages. Pass `root` to write into the frame's `#pp-status`
   * slot (shell); otherwise a new line node is created for the engine to place inside the stage.
   */
  function status(options) {
    const opts = options || {};
    const doc = opts.doc;
    const root = opts.root && typeof opts.root === "object" ? opts.root : make(doc, "div");
    root.setAttribute("data-ui", "status");
    setStyle(root, "min-height:1.4em;text-align:center;font-weight:600;");
    function set(text) { root.textContent = String(text || ""); }
    if (opts.text) set(opts.text);
    return { root, set };
  }

  const HUD_ORDER = ["score", "time", "level", "lines", "moves", "mistakes", "best"];

  function hudLabel(key, labels) {
    const cap = String(key).charAt(0).toUpperCase() + String(key).slice(1);
    const given = labels && (labels[key] || labels[cap]);
    return given ? String(given) : cap;
  }

  /**
   * The HUD line (D64): renders `#game-score` from a values object. `set({ score: 12, time: 43 })`
   * becomes "Score: 12 · Time: 43" (known keys in a stable order, unknown keys after them);
   * `set({ text: "…" })` writes a raw line. `root` defaults to `#game-score` inside the frame's HUD
   * slot, so legacy engines that set that node's text and kit engines agree on where the score lives.
   */
  function hud(options) {
    const opts = options || {};
    const doc = opts.doc;
    const labels = opts.labels || {};
    const root = opts.root && typeof opts.root === "object"
      ? opts.root
      : (byId(doc, "game-score") || identify(make(doc, "div"), "game-score"));
    root.setAttribute("data-ui", "hud");
    let current = {};
    function set(values) {
      const input = values || {};
      current = { ...current, ...input };
      if (typeof input.text === "string" && input.text !== "") {
        root.textContent = input.text;
        return root.textContent;
      }
      const keys = HUD_ORDER.filter((key) => current[key] !== undefined && current[key] !== null && current[key] !== "");
      for (const key of Object.keys(current)) {
        if (HUD_ORDER.indexOf(key) !== -1 || key === "text") continue;
        if (current[key] === undefined || current[key] === null || current[key] === "") continue;
        keys.push(key);
      }
      const parts = keys.map((key) => hudLabel(key, labels) + ": " + current[key]);
      root.textContent = parts.join(" · ");
      return root.textContent;
    }
    return { root, set, get: (key) => current[key] };
  }

  /** A seeded PRNG (same LCG shape as the contract's replay rng) for pure puzzle generation. */
  function rng(seed) {
    let state = (Number(seed) || 0) >>> 0;
    if (state === 0) state = 1;
    return function next() {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x7fffffff;
    };
  }

  /** Deterministic Fisher–Yates shuffle; accepts a seed or an rng function. */
  function shuffle(list, seed) {
    const input = Array.isArray(list) ? list.slice() : [];
    const next = typeof seed === "function" ? seed : rng(seed);
    for (let index = input.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(next() * (index + 1));
      const value = input[index];
      input[index] = input[swap];
      input[swap] = value;
    }
    return input;
  }

  /**
   * The platform shell (D64): one call that binds an engine to the frame-owned chrome.
   *
   *   const view = ui.shell({ doc, labels, levels: config.difficulty, value: state.level,
   *     onChange: (level) => { … }, onRestart: () => { … }, onAgain: () => { … } });
   *   view.difficulty   the ui.difficultyBar rendered into #pp-difficulty (null without levels)
   *   view.hud          the ui.hud writing #game-score in the HUD slot
   *   view.status       the ui.status writing #pp-status in the footer
   *   view.setResult({ outcome: "win" | "lose", detail, title })   shows the overlay + animation
   *   view.hideResult()                                            hides it (call from restart/render)
   *   view.stage        the #game-surface node (append the board to it)
   *   view.chrome       the full resolveChrome(doc) result
   */
  function shell(options) {
    const opts = options || {};
    const doc = opts.doc;
    const labels = opts.labels || {};
    const chrome = resolveChrome(doc);
    if (!chrome) return null;
    const difficulty = (chrome.difficultySlot && Array.isArray(opts.levels) && opts.levels.length > 0)
      ? difficultyBar({ doc, levels: opts.levels, value: opts.value, onChange: opts.onChange, labels, root: chrome.difficultySlot })
      : null;
    const hudLine = hud({ doc, labels });
    const statusLine = status({ doc, root: chrome.statusSlot || undefined });
    if (chrome.restartButton && typeof opts.onRestart === "function") {
      chrome.restartButton.addEventListener("click", opts.onRestart);
    }
    // The frame wires #pp-again to handle.restart(); an engine may also pass onAgain for its own
    // render hook (e.g. to hide the result). Both calls are idempotent restarts.
    const again = byId(doc, CHROME_IDS.againButton);
    if (again && typeof opts.onAgain === "function") again.addEventListener("click", opts.onAgain);
    function setResult(result) {
      const input = result || {};
      const outcome = input.outcome === "win" ? "win" : "lose";
      const overlay = chrome.overlay;
      if (!overlay) return null;
      const fallbackTitle = outcome === "win"
        ? (labels.win || "You win!")
        : (input.reason === "time" ? (labels.timeUp || labels.lose || "Time's up") : (labels.lose || "Game over"));
      const title = input.title || fallbackTitle;
      const detail = input.detail || "";
      const titleNode = byId(doc, CHROME_IDS.overlayTitle);
      const detailNode = byId(doc, CHROME_IDS.overlayDetail);
      const againNode = byId(doc, CHROME_IDS.againButton);
      if (titleNode) titleNode.textContent = String(title);
      if (detailNode) detailNode.textContent = String(detail);
      if (againNode) againNode.textContent = String(input.againLabel || labels.playAgain || "Play again");
      overlay.setAttribute("data-outcome", outcome);
      overlay.setAttribute("data-open", "true");
      overlay.hidden = false;
      if (typeof overlay.removeAttribute === "function") overlay.removeAttribute("hidden");
      return { outcome, title, detail };
    }
    function hideResult() {
      const overlay = chrome.overlay;
      if (!overlay) return;
      overlay.setAttribute("data-open", "false");
      overlay.setAttribute("hidden", "");
      overlay.hidden = true;
    }
    return {
      chrome,
      stage: chrome.stage,
      restartButton: chrome.restartButton,
      difficulty,
      hud: hudLine,
      status: statusLine,
      setResult,
      hideResult,
    };
  }

  return {
    version: VERSION,
    grid,
    difficultyBar,
    popover,
    status,
    hud,
    shell,
    resolveChrome,
    buildRegions,
    rng,
    shuffle,
    styleMap,
  };
});

