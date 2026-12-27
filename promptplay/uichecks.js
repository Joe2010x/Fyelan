/**
 * Deterministic convention checks (D62): the objective part of a game review, run by the sandbox
 * right after `mount()` and before any synthetic click.
 *
 * The LLM reviewer used to be the only thing that noticed a 3×3 border or a missing control — and
 * it was inconsistent (one attempt missed the border, another only reported the lose rule). These
 * checks look at the mounted DOM directly and return structured failures with codes the writer
 * sees on its next attempt and the user sees in the Studio.
 *
 * D63 adds two things the static DOM could not see:
 *   - a rendered-board check for the other mechanics (`sliding-blocks`, `falling-blocks`): the
 *     surface must actually hold a board of cell nodes, and the falling-blocks score must show;
 *   - `interact()`, a click script for `grid-deduction` run after `run()`: a given cell never opens
 *     the digit pad, an editable cell opens it, and a digit click writes that digit into the cell.
 *     A mount whose clicks are wired to nothing used to pass every check.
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
    UI_CELL_INTERACTION_FAILED: "ui_cell_interaction_failed",
    UI_SCORE_MISSING: "ui_score_missing",
    UI_SHELL_MISSING: "ui_shell_missing",
  };
  const HOST_IDS = [
    "game-surface", "game-score", "game-restart",
    "pp-shell", "pp-top", "pp-difficulty", "pp-hud", "pp-footer", "pp-status", "pp-controls",
    "pp-overlay", "pp-overlay-title", "pp-overlay-detail", "pp-again",
  ];

  function collect(node, out) {
    const list = out || [];
    if (!node || typeof node !== "object") return list;
    list.push(node);
    for (const child of node.children || []) collect(child, list);
    return list;
  }

  /** Is `node` somewhere inside `ancestor` (an ancestor walk — the fake host links parentNode)? */
  function isInside(ancestor, node) {
    let walk = node || null;
    while (walk) {
      if (walk === ancestor) return true;
      walk = walk.parentNode || null;
    }
    return false;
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

  /**
   * Element leaves inside `scope`: the nodes a rendered board is made of. Text nodes are skipped;
   * a nested board (a row per row, or `ui.grid`) is flattened to the same count.
   */
  function boardLeaves(scope) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children || []) {
        const kids = child.children || [];
        if (kids.length === 0) {
          if (child.nodeType === 3 || !tagOf(child)) continue; // a text node is not a cell
          out.push(child);
          continue;
        }
        walk(child);
      }
    };
    if (scope) walk(scope);
    return out;
  }

  /** The board cells: `[data-cell]` markers (the kit), else the largest same-parent button group. */
  function cellNodes(scopeNodes, size) {
    let cells = scopeNodes.filter((node) => attr(node, "data-cell") !== null);
    if (cells.length === size * size) return cells;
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
    return cells;
  }

  /** The 1–9 pad buttons: `[data-digit]` markers (the kit), else buttons whose whole text is a digit. */
  function digitNodes(scopeNodes, cells, levelNodes) {
    return scopeNodes.filter((node) => {
      const dataDigit = attr(node, "data-digit");
      if (dataDigit !== null) return /^[1-9]$/.test(String(dataDigit));
      if (tagOf(node) !== "BUTTON" || cells.includes(node) || levelNodes.includes(node)) return false;
      return /^[1-9]$/.test(textOf(node));
    });
  }

  /** The pad container: the `[data-ui="popover"]` ancestor of the digits, else their parent. */
  function popoverOf(scope, digitButtons) {
    if (!digitButtons || digitButtons.length === 0) return null;
    let walk = digitButtons[0];
    while (walk && walk !== scope) {
      if (attr(walk, "data-ui") === "popover") return walk;
      walk = walk.parentNode;
    }
    return digitButtons[0].parentNode;
  }

  /** A node is hidden when it or an ancestor (up to `scope`) is display:none / hidden / `data-open="false"`. */
  function isHidden(node, scope) {
    let walk = node;
    while (walk) {
      const css = cssOf(walk);
      if (
        css.display === "none" ||
        css.visibility === "hidden" ||
        walk.hidden === true ||
        attr(walk, "data-open") === "false" ||
        (walk.classList && typeof walk.classList.contains === "function" && walk.classList.contains("hidden"))
      ) {
        return true;
      }
      if (walk === scope) break;
      walk = walk.parentNode;
    }
    return false;
  }

  /** The visible text of a node including its descendants (the fake DOM keeps textContent per node). */
  function fullText(node) {
    if (!node) return "";
    const own = node.textContent != null ? String(node.textContent) : "";
    const kids = (node.children || [])
      .map((child) => (child.nodeType === 3 ? String(child.textContent || "") : fullText(child)))
      .join("");
    return (own + kids).trim();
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

    // 1) Host DOM safety: the real iframe has the fixed shell (D64) — #game-surface, #game-score,
    // #game-restart, and the chrome slots #pp-difficulty/#pp-hud/#pp-status/#pp-controls/#pp-overlay.
    // A lookup of anything else that the engine never built would be null in production too.
    const finalIds = new Set(all.map((node) => node && node.id).filter(Boolean));
    const seenUnknown = new Set();
    for (const lookup of (host.lookups || [])) {
      if (!lookup || lookup.found || HOST_IDS.includes(lookup.id)) continue;
      if (finalIds.has(lookup.id) || seenUnknown.has(lookup.id)) continue;
      seenUnknown.add(lookup.id);
      add(
        CODES.UNKNOWN_HOST_ELEMENT,
        `the engine looked up #${lookup.id}, which the host does not provide (host ids are #game-surface, #game-score, #game-restart and the shell slots #pp-difficulty, #pp-hud, #pp-status, #pp-controls, #pp-overlay) and never created it — use ui.shell(...) for the chrome or build the control inside #game-surface`,
        { extra: { id: lookup.id } },
      );
    }

    const mechanic = String((manifest && manifest.mechanic) || "").trim();
    const board = config.board || {};
    const size = Math.max(2, Number(board.size) || 9);

    // 1b) The other mechanics: the surface must hold a rendered board (D63). The grid checks below
    // are Sudoku-shaped; without this a falling-blocks engine that mounts nothing passed every check.
    if (mechanic === "sliding-blocks" || mechanic === "falling-blocks") {
      // The boards are the ones the conventions name (knowledge.js ARCHETYPES): a 10×20 well for
      // falling blocks (the platform engine's fixed W×H) and a 4×5 board for sliding blocks. The
      // spec's board.size is a cell count for the former and a column count for the latter, so it
      // is not used as the expected node count.
      const expected = mechanic === "falling-blocks" ? 200 : 20;
      const leaves = boardLeaves(scope);
      if (leaves.length < expected) {
        add(
          CODES.UI_GRID_MISSING,
          `expected ${mechanic === "falling-blocks"
            ? "a falling-blocks board of 10×20 = 200 cells"
            : "a 4×5 sliding-blocks board of at least 20 cells"} inside #game-surface, found ${leaves.length} rendered nodes — build the board once in mount() with ui.grid({ rows: ${mechanic === "falling-blocks" ? "20, cols: 10" : "5, cols: 4"}, ... })`,
        );
      }
      if (mechanic === "falling-blocks" && host.score) {
        if (textOf(host.score) === "") {
          add(
            CODES.UI_SCORE_MISSING,
            "the score line (#game-score) is empty after mount — the falling-blocks score and cleared-line count must be visible from the first frame (update doc.getElementById(\"game-score\") in render())",
          );
        }
      }
      return { failures };
    }

    if (mechanic !== "grid-deduction") return { failures };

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
    const cells = cellNodes(scopeNodes, size);
    if (cells.length !== size * size) {
      add(CODES.UI_GRID_MISSING, `expected ${size * size} cell buttons inside #game-surface, found ${cells.length} — build the board with ui.grid(...)`);
      return { failures };
    }

    // 2) Difficulty selector: exists for every level and sits above the grid in DOM order. With the
    // platform shell (D64) the selector lives in the top bar (#pp-difficulty), outside the stage —
    // so it is searched across the whole frame, while the grid stays scoped to #game-surface.
    const levels = Array.isArray(config.difficulty) ? config.difficulty.map(String) : [];
    const levelNodes = [];
    if (levels.length > 0) {
      for (const node of all) {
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
          `no difficulty control for ${levels.join("/")} in the frame (missing: ${missingLevels.join(", ")}) — build it with ui.shell(...) / ui.difficultyBar(...) above the grid`,
        );
      } else {
        const firstCellIndex = all.indexOf(cells[0]);
        const firstLevelIndex = Math.min(...levelNodes.map((node) => all.indexOf(node)));
        if (firstLevelIndex > firstCellIndex) {
          add(CODES.UI_DIFFICULTY_NOT_TOP, "the difficulty control must sit above the grid (it appears after the first cell in DOM order)");
        }
        // 2b) The frame owns the chrome (D64). The difficulty control belongs in the top bar
        // (#pp-difficulty), outside the stage: a bar the engine builds inside #game-surface is a
        // second chrome row next to the frame's own, and the player sees two (D66).
        const slot = all.find((node) => node && node.id === "pp-difficulty");
        if (slot) {
          const outside = levelNodes.filter((node) => !isInside(slot, node));
          if (outside.length > 0) {
            add(
              CODES.UI_SHELL_MISSING,
              "the difficulty control is not inside the frame's top bar (#pp-difficulty) — take the chrome from the shell instead of building it: const view = ui.shell({ doc, labels, levels: config.difficulty, value, onChange }); view.difficulty is bound to #pp-difficulty (ui.difficultyBar({ doc, root: view.chrome.difficultySlot }) is the manual form)",
            );
          }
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
    const digitButtons = digitNodes(scopeNodes, cells, levelNodes);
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
      const container = popoverOf(scope, digitButtons);
      if (!isHidden(container, scope)) {
        add(CODES.UI_POPOVER_VISIBLE, "the digit pad is visible before any cell is selected — create it hidden with ui.popover(...) and show it under the selected cell");
      }
    }

    return { failures };
  }

  /**
   * The click script (D63), run by the mount smoke after `run()` passed: the pad exists, starts
   * hidden and every other convention held. It clicks, in order:
   *
   *   1. a given cell  → the pad must stay hidden (a given digit is not editable);
   *   2. an editable cell → the pad must open (under the clicked cell);
   *   3. the pad's digit → the cell must show that digit.
   *
   * This is the check the pure replay and the static DOM both missed: an engine whose onCell and
   * onDigit were never wired to `tap`/`place` looked perfect on paper and was unplayable.
   */
  function interact(context) {
    const ctx = context || {};
    const engine = ctx.engine || {};
    const manifest = ctx.manifest || {};
    const config = ctx.config || engine.config || {};
    const host = ctx.host || {};
    const pump = typeof ctx.pump === "function" ? ctx.pump : () => {};
    const failures = [];
    const add = (code, message, extra) => failures.push({ code, message, ...(extra || {}) });
    const mechanic = String((manifest && manifest.mechanic) || "").trim();
    if (mechanic !== "grid-deduction") return { failures };

    const root = host.root || (host.document && host.document.body) || null;
    const scope = host.surface || root;
    if (!scope) return { failures };
    const board = config.board || {};
    const size = Math.max(2, Number(board.size) || 9);
    const scopeNodes = collect(scope);
    const cells = cellNodes(scopeNodes, size);
    if (cells.length !== size * size) return { failures }; // run() already reported the missing grid

    const levels = Array.isArray(config.difficulty) ? config.difficulty.map(String) : [];
    const levelNodes = scopeNodes.filter((node) => (
      (attr(node, "data-level") !== null && levels.includes(String(attr(node, "data-level")))) ||
      (tagOf(node) === "BUTTON" && !cells.includes(node) && levels.includes(textOf(node)))
    ));
    const digitButtons = digitNodes(scopeNodes, cells, levelNodes);
    const pad = popoverOf(scope, digitButtons);
    if (!pad || digitButtons.length === 0) return { failures }; // run() already reported the missing pad

    // The given/editable split comes from `data-given` when the engine marks it (the kit
    // convention), else from the cell text: a puzzle cell without a digit is an editable cell.
    const isGiven = (cell) => {
      const flag = attr(cell, "data-given");
      if (flag !== null) return String(flag) === "1" || String(flag) === "true";
      return textOf(cell) !== "";
    };
    const editable = cells.find((cell) => !isGiven(cell));
    const given = cells.find((cell) => isGiven(cell));
    if (!editable) return { failures }; // a board of givens only is a puzzle bug the replay catches

    if (given) {
      given.click();
      pump();
      if (!isHidden(pad, scope)) {
        add(
          CODES.UI_CELL_INTERACTION_FAILED,
          "tapping a given cell opened the digit pad — a given digit is not editable; tap(state, x, y) must clear the selection and mount must not show the pad on a given cell",
        );
        return { failures };
      }
    }

    editable.click();
    pump();
    if (isHidden(pad, scope)) {
      add(
        CODES.UI_CELL_INTERACTION_FAILED,
        "clicking an editable cell did not open the digit pad — wire ui.grid's onCell to tap(state, x, y) and call ui.popover's show(cell) for a non-given cell",
      );
      return { failures };
    }

    const digitButton = digitButtons.find((button) => String(attr(button, "data-digit") || textOf(button)) === "1") || digitButtons[0];
    const value = String(attr(digitButton, "data-digit") || textOf(digitButton));
    const before = fullText(editable);
    digitButton.click();
    pump();
    const after = fullText(editable);
    if (after === before || !after.includes(value)) {
      add(
        CODES.UI_CELL_INTERACTION_FAILED,
        `clicking the pad's ${value} did not write it into the selected cell (the cell text stayed ${JSON.stringify(before)}) — wire ui.popover's onDigit to place(state, digit) and re-render the cell`,
        { extra: { digit: value, before, after } },
      );
    }
    return { failures };
  }

  return { run, interact, HOST_IDS };
});

