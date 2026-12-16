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
  const VERSION = "1.0.0";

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
    const thick = groupBorderPx + "px solid rgba(0,0,0,.75)";
    const thin = "1px solid rgba(0,0,0,.2)";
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
            "font:inherit;cursor:pointer;background:" + (shadeOn ? "#f1f1f1" : "#ffffff") + ";color:inherit;" +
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

  /** The top difficulty selector: one button per level with `data-level`. */
  function difficultyBar(options) {
    const opts = options || {};
    const doc = opts.doc;
    const levels = Array.isArray(opts.levels) ? opts.levels.slice() : [];
    const root = make(doc, "div");
    root.setAttribute("data-ui", "difficulty");
    setStyle(root, "display:flex;gap:6px;justify-content:center;flex-wrap:wrap;margin-bottom:6px;");
    const buttons = [];
    levels.forEach(function (level) {
      const button = make(doc, "button");
      button.setAttribute("type", "button");
      button.setAttribute("data-level", String(level));
      button.textContent = String(level);
      setStyle(
        button,
        "padding:.25rem .6rem;border:1px solid currentColor;border-radius:.4rem;background:transparent;" +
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
      "padding:4px;background:#ffffff;border:1px solid rgba(0,0,0,.7);border-radius:6px;" +
      "box-shadow:0 2px 10px rgba(0,0,0,.25);";
    const root = make(doc, "div");
    root.setAttribute("data-ui", "popover");
    const buttons = [];
    digits.forEach(function (digit) {
      const button = make(doc, "button");
      button.setAttribute("type", "button");
      button.setAttribute("data-digit", String(digit));
      button.textContent = String(digit);
      setStyle(button, "width:32px;height:32px;padding:0;border:1px solid rgba(0,0,0,.25);border-radius:4px;background:transparent;color:inherit;font:inherit;cursor:pointer;");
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
      setStyle(erase, "width:32px;height:32px;padding:0;border:1px solid rgba(0,0,0,.25);border-radius:4px;background:transparent;color:inherit;font:inherit;cursor:pointer;");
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


  /** A status line for win/lose/time messages, appended inside the surface. */
  function status(options) {
    const opts = options || {};
    const doc = opts.doc;
    const root = make(doc, "div");
    root.setAttribute("data-ui", "status");
    setStyle(root, "min-height:1.4em;text-align:center;font-weight:600;");
    function set(text) { root.textContent = String(text || ""); }
    if (opts.text) set(opts.text);
    return { root, set };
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

  return { version: VERSION, grid, difficultyBar, popover, status, rng, shuffle, styleMap };
});

