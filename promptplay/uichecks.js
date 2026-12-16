/**
 * Deterministic convention checks (D62): the objective part of a game review, run by the sandbox
 * right after `mount()` and before any synthetic click.
 *
 * The LLM reviewer used to be the only thing that noticed a 3×3 border or a missing control — and
 * it was inconsistent (one attempt missed the border, another only reported the lose rule). These
 * checks look at the mounted DOM directly and return structured failures with codes the writer
 * sees on its next attempt and the user sees in the Studio.
 *
 * UMD; depends on errcodes.js.
 */
(function (root, factory) {
  const api = factory(typeof module !== "undefined" ? require("./errcodes.js") : root && root.FyelanPromptPlayErrorCodes);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayUIChecks = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (errcodes) {
  const CODES = (errcodes && errcodes.CODES) || {
    UNKNOWN_HOST_ELEMENT: "unknown_host_element",
    UI_GRID_MISSING: "ui_grid_missing",
    UI_DIFFICULTY_MISSING: "ui_difficulty_missing",
    UI_DIFFICULTY_NOT_TOP: "ui_difficulty_not_on_top",
    UI_PAD_MISSING: "ui_pad_missing",
    UI_POPOVER_VISIBLE: "ui_popover_visible_initially",
    CONVENTION_GROUP_BORDER_MISSING: "convention_group_border_missing",
    CONVENTION_GROUP_SHADE_MISSING: "convention_group_shade_missing",
  };
  const HOST_IDS = ["game-surface", "game-score", "game-restart"];

  function collect(node, out) {
    const list = out || [];
    if (!node || typeof node !== "object") return list;
    list.push(node);
    for (const child of node.children || []) collect(child, list);
    return list;
  }

  function tagOf(node) {
    return String((node && node.tagName) || "").toUpperCase();
  }

  function attr(node, name) {
    return node && typeof node.getAttribute === "function" ? node.getAttribute(name) : null;
  }

  function textOf(node) {
    return String(node && node.textContent != null ? node.textContent : "").trim();
  }

  function cssOf(node) {
    const css = {};
    if (!node) return css;
    const attrCss = attr(node, "style");
    if (attrCss) {
      for (const part of String(attrCss).split(";")) {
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

  function sideWidth(css, side) {
    const raw = css["border-" + side] || css["border-" + side + "-width"] || css.border || css["border-width"] || "";
    const match = String(raw).match(/(\d+(?:\.\d+)?)px/);
    if (match) return Number(match[1]);
    const width = css["border-" + side + "-width"];
    if (typeof width === "string") {
      const parsed = parseFloat(width);
      if (Number.isFinite(parsed)) return parsed;
    }
    return 1;
  }

  function run(context) {
    const ctx = context || {};
    const engine = ctx.engine || {};
    const manifest = ctx.manifest || {};
    const config = ctx.config || engine.config || {};
    const host = ctx.host || {};
    const failures = [];
    const add = (code, message, extra) => failures.push({ code, message, ...(extra || {}) });

    const root = host.root || (host.document && host.document.body) || null;
    const scope = host.surface || root;
    const all = root ? collect(root) : [];

    // 1) Host DOM safety: the real iframe has only #game-surface, #game-score and #game-restart.
    // A lookup of anything else that the engine never built would be null in production too.
    const finalIds = new Set(all.map((node) => node && node.id).filter(Boolean));
    const seenUnknown = new Set();
    for (const lookup of (host.lookups || [])) {
      if (!lookup || lookup.found || HOST_IDS.includes(lookup.id)) continue;
      if (finalIds.has(lookup.id) || seenUnknown.has(lookup.id)) continue;
      seenUnknown.add(lookup.id);
      add(
        CODES.UNKNOWN_HOST_ELEMENT,
        `the engine looked up #${lookup.id}, which the host does not provide (only #game-surface, #game-score, #game-restart exist) and never created it — build the control inside #game-surface`,
        { extra: { id: lookup.id } },
      );
    }

    const mechanic = String((manifest && manifest.mechanic) || "").trim();
    if (mechanic !== "grid-deduction") return { failures };

    const board = config.board || {};
    const size = Math.max(2, Number(board.size) || 9);
    const groupColsRaw = Math.max(1, Number((board.groups && board.groups.cols) || 1));
    const groupRowsRaw = Math.max(1, Number((board.groups && board.groups.rows) || 1));
    const groupCols = groupColsRaw > 1 ? groupColsRaw : size;
    const groupRows = groupRowsRaw > 1 ? groupRowsRaw : size;
    const look = config.look || {};
    const groupLook = look.group || {};
    const groupBorderPx = Math.max(1, Number(groupLook.borderPx) || 2);
    const groupShade = groupLook.shade === true;
    const grouped = groupCols > 1 && groupRows > 1 && (groupCols < size || groupRows < size);

    const scopeNodes = scope ? collect(scope) : all;
    let cells = scopeNodes.filter((node) => attr(node, "data-cell") !== null);
    if (cells.length !== size * size) {
      // No kit markers: find the largest group of buttons that share a parent, ignoring pad/level keys.
      const buttons = scopeNodes.filter((node) => (
        tagOf(node) === "BUTTON" &&
        attr(node, "data-digit") === null &&
        attr(node, "data-level") === null &&
        attr(node, "data-erase") === null
      ));
      const byParent = new Map();
      for (const button of buttons) {
        const parent = button.parentNode;
        if (!parent) continue;
        if (!byParent.has(parent)) byParent.set(parent, []);
        byParent.get(parent).push(button);
      }
      let best = [];
      for (const list of byParent.values()) if (list.length > best.length) best = list;
      if (best.length === size * size) cells = best;
    }
    if (cells.length !== size * size) {
      add(CODES.UI_GRID_MISSING, `expected ${size * size} cell buttons inside #game-surface, found ${cells.length} — build the board with ui.grid(...)`);
      return { failures };
    }

    // 2) Difficulty selector: exists for every level and sits above the grid in DOM order.
    const levels = Array.isArray(config.difficulty) ? config.difficulty.map(String) : [];
    const levelNodes = [];
    if (levels.length > 0) {
      for (const node of scopeNodes) {
        const dataLevel = attr(node, "data-level");
        if (dataLevel !== null && levels.includes(String(dataLevel))) {
          levelNodes.push(node);
          continue;
        }
        if (tagOf(node) === "OPTION" && levels.includes(textOf(node))) {
          levelNodes.push(node);
          continue;
        }
        if (tagOf(node) === "BUTTON" && !cells.includes(node) && levels.includes(textOf(node))) {
          levelNodes.push(node);
        }
      }
      const foundLevels = new Set(levelNodes.map((node) => String(attr(node, "data-level") || textOf(node))));
      const missingLevels = levels.filter((level) => !foundLevels.has(level));
      if (missingLevels.length > 0) {
        add(
          CODES.UI_DIFFICULTY_MISSING,
          `no difficulty control for ${levels.join("/")} inside #game-surface (missing: ${missingLevels.join(", ")}) — build it with ui.difficultyBar(...) above the grid`,
        );
      } else {
        const firstCellIndex = scopeNodes.indexOf(cells[0]);
        const firstLevelIndex = Math.min(...levelNodes.map((node) => scopeNodes.indexOf(node)));
        if (firstLevelIndex > firstCellIndex) {
          add(CODES.UI_DIFFICULTY_NOT_TOP, "the difficulty control must sit above the grid (it appears after the first cell in DOM order)");
        }
      }
    }
    const styles = cells.map((cell) => cssOf(cell));

    // 3) 3×3 box borders: boundary edges >= group.borderPx, inner edges thinner (or wrapper boxes).
    if (grouped) {
      const widths = styles.map((css) => ({
        top: sideWidth(css, "top"),
        right: sideWidth(css, "right"),
        bottom: sideWidth(css, "bottom"),
        left: sideWidth(css, "left"),
      }));
      let boundaryThin = null;
      let interiorThick = null;
      for (let index = 0; index < cells.length; index += 1) {
        const x = index % size;
        const y = Math.floor(index / size);
        const w = widths[index];
        const onLeftBoxEdge = x > 0 && x % groupCols === 0;
        const onRightBoxEdge = x < size - 1 && (x + 1) % groupCols === 0;
        const onTopBoxEdge = y > 0 && y % groupRows === 0;
        const onBottomBoxEdge = y < size - 1 && (y + 1) % groupRows === 0;
        if (onLeftBoxEdge && w.left < groupBorderPx && !boundaryThin) boundaryThin = { x, y, side: "left", width: w.left };
        if (onRightBoxEdge && w.right < groupBorderPx && !boundaryThin) boundaryThin = { x, y, side: "right", width: w.right };
        if (onTopBoxEdge && w.top < groupBorderPx && !boundaryThin) boundaryThin = { x, y, side: "top", width: w.top };
        if (onBottomBoxEdge && w.bottom < groupBorderPx && !boundaryThin) boundaryThin = { x, y, side: "bottom", width: w.bottom };
        if (x > 0 && !onLeftBoxEdge && w.left >= groupBorderPx && !interiorThick) interiorThick = { x, y, side: "left", width: w.left };
        if (x < size - 1 && !onRightBoxEdge && w.right >= groupBorderPx && !interiorThick) interiorThick = { x, y, side: "right", width: w.right };
        if (y > 0 && !onTopBoxEdge && w.top >= groupBorderPx && !interiorThick) interiorThick = { x, y, side: "top", width: w.top };
        if (y < size - 1 && !onBottomBoxEdge && w.bottom >= groupBorderPx && !interiorThick) interiorThick = { x, y, side: "bottom", width: w.bottom };
      }
      const wrappers = scopeNodes.filter((node) => (
        node !== scope &&
        !cells.includes(node) &&
        sideWidth(cssOf(node), "left") >= groupBorderPx &&
        sideWidth(cssOf(node), "top") >= groupBorderPx
      ));
      const wrappersOk = wrappers.length >= groupCols * groupRows;
      if (!wrappersOk && (boundaryThin || interiorThick)) {
        const detail = interiorThick
          ? `inner cell edges also use ${interiorThick.width}px (group.borderPx=${groupBorderPx}); only cells on a 3×3 box edge should get the thick border`
          : `cell (${boundaryThin.x},${boundaryThin.y}) ${boundaryThin.side} border is ${boundaryThin.width}px, expected at least ${groupBorderPx}px on a box edge`;
        add(
          CODES.CONVENTION_GROUP_BORDER_MISSING,
          `3×3 boxes are not separated by a thicker border: ${detail} — use ui.grid({ rows, cols, groupCols, groupRows, groupBorderPx, shade }) or draw thick borders on the box edges only`,
          { extra: { borderPx: groupBorderPx } },
        );
      }
    }
    if (groupShade && grouped) {
      const backgrounds = new Set(styles.map((css) => String(css.background || css["background-color"] || "").toLowerCase()));
      const meaningful = [...backgrounds].filter((value) => value !== "" && value !== "transparent");
      if (new Set(meaningful).size < 2) {
        add(
          CODES.CONVENTION_GROUP_SHADE_MISSING,
          "3×3 boxes do not alternate shading (config.look.group.shade=true) — use ui.grid({ ... shade: true ... }) or alternate the box background",
        );
      }
    }


    // 4) Digit pad: 1–9 + erase exist, and the pad starts hidden.
    const digitButtons = scopeNodes.filter((node) => {
      const dataDigit = attr(node, "data-digit");
      if (dataDigit !== null) return /^[1-9]$/.test(String(dataDigit));
      if (tagOf(node) !== "BUTTON" || cells.includes(node) || levelNodes.includes(node)) return false;
      return /^[1-9]$/.test(textOf(node));
    });
    const digitSet = new Set(digitButtons.map((node) => String(attr(node, "data-digit") || textOf(node))));
    const hasErase = scopeNodes.some((node) => (
      attr(node, "data-erase") !== null ||
      (tagOf(node) === "BUTTON" && !cells.includes(node) && levelNodes.indexOf(node) === -1 && /^[✕×xX]$/.test(textOf(node)))
    ));
    if (digitButtons.length < 9 || digitSet.size < 9 || !hasErase) {
      add(
        CODES.UI_PAD_MISSING,
        `expected a 1–9 digit pad with an erase key inside #game-surface (found digits: ${[...digitSet].sort().join(",") || "none"}, erase=${hasErase}) — create it once with ui.popover(...)`,
      );
    } else {
      let container = null;
      let walk = digitButtons[0];
      while (walk && walk !== scope) {
        if (attr(walk, "data-ui") === "popover") {
          container = walk;
          break;
        }
        walk = walk.parentNode;
      }
      if (!container) container = digitButtons[0].parentNode;
      let hidden = false;
      let node = container;
      while (node) {
        const css = cssOf(node);
        if (css.display === "none" || node.hidden === true || (node.classList && node.classList.contains && node.classList.contains("hidden"))) {
          hidden = true;
          break;
        }
        if (node === scope) break;
        node = node.parentNode;
      }
      if (!hidden) {
        add(CODES.UI_POPOVER_VISIBLE, "the digit pad is visible before any cell is selected — create it hidden with ui.popover(...) and show it under the selected cell");
      }
    }

    return { failures };
  }

  return { run, HOST_IDS };
});

