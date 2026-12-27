const test = require("node:test");
const assert = require("node:assert/strict");

const uikit = require("../promptplay/uikit.js");
const mountSmoke = require("../promptplay/mountsmoke.js");
const uichecks = require("../promptplay/uichecks.js");

/**
 * The platform shell (D64): the frame owns the chrome (top bar with the difficulty slot and HUD,
 * the #game-surface stage, the footer with status/controls and the win/lose overlay). `resolveChrome`
 * is the adapter — Option A reads the frame's fixed nodes, Option B (`buildRegions`) constructs the
 * identical structure — and `ui.shell` binds an engine to it in one call.
 */

test("uikit v2 exposes the shell adapter and stays self-contained for serialization (D64)", () => {
  assert.equal(uikit.version, "2.0.0");
  for (const name of ["grid", "difficultyBar", "popover", "status", "hud", "shell", "resolveChrome", "buildRegions", "rng", "shuffle", "styleMap"]) {
    assert.equal(typeof uikit[name], "function", name);
  }
  // game-frame.js serializes `String(api.factory)()`; the factory must not reference outer scope.
  const rebuilt = new Function("return (" + String(uikit.factory) + ")();")();
  assert.equal(typeof rebuilt.resolveChrome, "function");
  assert.equal(typeof rebuilt.shell, "function");
  assert.equal(rebuilt.version, "2.0.0");
});

test("resolveChrome reads the frame-owned shell (Option A) and returns every slot (D64)", () => {
  const host = mountSmoke.makeDocument();
  const chrome = uikit.resolveChrome(host.document);
  assert.equal(chrome.root, host.shell);
  assert.equal(chrome.stage, host.surface);
  assert.equal(chrome.restartButton, host.restart);
  assert.equal(chrome.overlay, host.overlay);
  assert.equal(chrome.top.id, "pp-top");
  assert.equal(chrome.footer.id, "pp-footer");
  assert.equal(chrome.difficultySlot.id, "pp-difficulty");
  assert.equal(chrome.hudSlot.id, "pp-hud");
  assert.equal(chrome.statusSlot.id, "pp-status");
  assert.equal(chrome.controlsSlot.id, "pp-controls");
  assert.equal(uikit.resolveChrome(host.document), chrome, "cached per document");
});

test("resolveChrome builds identical regions when the document has no shell (Option B) (D64)", () => {
  const host = mountSmoke.makeDocument();
  // Strip the shell and expose the three legacy nodes at the body, like a cached pre-shell frame.
  host.root.removeChild(host.shell);
  const score = host.document.createElement("div");
  score.id = "game-score";
  host.root.append(host.surface, score, host.restart);

  const chrome = uikit.resolveChrome(host.document);
  assert.notEqual(chrome.root, host.shell);
  assert.equal(chrome.root.id, "pp-shell");
  assert.equal(chrome.root.parentNode, host.root);
  assert.equal(chrome.stage, host.surface, "the existing #game-surface node is reused");
  assert.equal(chrome.restartButton, host.restart, "the existing #game-restart node is reused");
  assert.equal(chrome.hudSlot.children[0], score, "the existing #game-score moves into the HUD slot");
  for (const id of [
    "pp-top", "pp-difficulty", "pp-hud", "pp-footer", "pp-status", "pp-controls",
    "pp-overlay", "pp-overlay-title", "pp-overlay-detail", "pp-again",
  ]) {
    assert.ok(host.document.getElementById(id), `built #${id}`);
  }
  assert.equal(host.document.getElementById("game-score"), score);
});

test("ui.shell binds the difficulty bar, HUD, status, restart and overlay to the frame chrome (D64)", () => {
  const host = mountSmoke.makeDocument();
  const doc = host.document;
  const labels = {
    win: "You win!", lose: "Game over", timeUp: "Time's up", playAgain: "Play again",
    score: "Score", time: "Time", levelEasy: "Easy", levelMedium: "Medium", levelHard: "Hard",
  };
  let restarts = 0;
  const levels = [];
  const view = uikit.shell({
    doc,
    labels,
    levels: ["easy", "medium", "hard"],
    value: "easy",
    onChange: (level) => levels.push(level),
    onRestart: () => { restarts += 1; },
  });
  assert.equal(view.stage, host.surface);
  assert.equal(view.restartButton, host.restart);
  assert.equal(view.difficulty.buttons.length, 3);
  assert.deepEqual(view.difficulty.buttons.map((button) => button.textContent), ["Easy", "Medium", "Hard"]);
  assert.deepEqual(view.difficulty.buttons.map((button) => button.getAttribute("data-level")), ["easy", "medium", "hard"]);
  assert.equal(view.difficulty.buttons[0].getAttribute("aria-pressed"), "true");
  assert.equal(view.difficulty.root, doc.getElementById("pp-difficulty"), "the bar renders into the #pp-difficulty slot");
  assert.equal(doc.getElementById("pp-difficulty").children.length, 3);
  view.difficulty.buttons[1].click();
  assert.deepEqual(levels, ["medium"]);

  view.hud.set({ score: 12, time: 43 });
  assert.equal(host.score.textContent, "Score: 12 · Time: 43");
  view.hud.set({ level: "hard" });
  assert.equal(host.score.textContent, "Score: 12 · Time: 43 · Level: hard");
  view.hud.set({ text: "raw line" });
  assert.equal(host.score.textContent, "raw line");

  view.status.set("Solved!");
  assert.equal(doc.getElementById("pp-status").textContent, "Solved!");

  host.restart.click();
  assert.equal(restarts, 1, "the footer restart button calls onRestart");

  assert.equal(host.overlay.hidden, true);
  view.setResult({ outcome: "win", detail: "Score: 12" });
  assert.equal(host.overlay.hidden, false);
  assert.equal(host.overlay.getAttribute("data-open"), "true");
  assert.equal(host.overlay.getAttribute("data-outcome"), "win");
  assert.equal(doc.getElementById("pp-overlay-title").textContent, "You win!");
  assert.equal(doc.getElementById("pp-overlay-detail").textContent, "Score: 12");
  assert.equal(doc.getElementById("pp-again").textContent, "Play again");
  view.hideResult();
  assert.equal(host.overlay.hidden, true);
  assert.equal(host.overlay.getAttribute("data-open"), "false");

  view.setResult({ outcome: "lose", reason: "time" });
  assert.equal(doc.getElementById("pp-overlay-title").textContent, "Time's up");
  assert.equal(host.overlay.getAttribute("data-outcome"), "lose");
});

test("ui.hud defaults to #game-score and puts unknown keys after the known ones (D64)", () => {
  const host = mountSmoke.makeDocument();
  const line = uikit.hud({ doc: host.document, labels: { score: "Poäng" } });
  assert.equal(line.root, host.score);
  assert.equal(line.set({ score: 0, combo: 3 }), "Poäng: 0 · Combo: 3");
  assert.equal(line.get("combo"), 3);
});

test("a shell-based grid game passes the convention checks with its difficulty in the top bar (D64)", () => {
  const engine = {
    mount(doc, win, labels, ui) {
      const view = ui.shell({ doc, labels, levels: ["easy", "medium", "hard"], value: "easy", onRestart() {} });
      const board = ui.grid({
        doc, rows: 9, cols: 9, groupCols: 3, groupRows: 3,
        cellPx: 24, gapPx: 1, groupBorderPx: 2, shade: true, onCell() {},
      });
      const pad = ui.popover({ doc });
      board.root.appendChild(pad.root);
      view.stage.append(board.root);
      view.hud.set({ score: 0, time: 60 });
      let raf = win.requestAnimationFrame(function loop() {
        raf = win.requestAnimationFrame(loop);
      });
      return {
        getState: () => ({ cells: board.cells.length }),
        restart() {},
        stop() { win.cancelAnimationFrame(raf); },
      };
    },
  };
  const config = {
    board: { size: 9, groups: { cols: 3, rows: 3 } },
    difficulty: ["easy", "medium", "hard"],
    look: { group: { cols: 3, rows: 3, borderPx: 2, shade: true } },
  };
  const result = mountSmoke.run(engine, { mechanic: "grid-deduction" }, { ui: uikit, config, checks: uichecks.run });
  assert.equal(result.ok, true, result.errors.join("; "));
});

test("a grid game that builds its own difficulty bar inside the stage fails ui_shell_missing (D66)", () => {
  // The board and the pad still come from the kit; only the chrome is hand-built (pre-shell style):
  // the difficulty bar is appended to #game-surface instead of the frame's #pp-difficulty slot.
  const engine = {
    mount(doc, win, labels, ui) {
      const surface = doc.getElementById("game-surface");
      const diff = ui.difficultyBar({ doc, levels: ["easy", "medium", "hard"], value: "easy", onChange() {} });
      const board = ui.grid({
        doc, rows: 9, cols: 9, groupCols: 3, groupRows: 3,
        cellPx: 24, gapPx: 1, groupBorderPx: 2, shade: true, onCell() {},
      });
      const pad = ui.popover({ doc });
      board.root.appendChild(pad.root);
      surface.append(diff.root, board.root);
      let raf = win.requestAnimationFrame(function loop() { raf = win.requestAnimationFrame(loop); });
      return {
        getState: () => ({ cells: board.cells.length }),
        restart() {},
        stop() { win.cancelAnimationFrame(raf); },
      };
    },
  };
  const config = {
    board: { size: 9, groups: { cols: 3, rows: 3 } },
    difficulty: ["easy", "medium", "hard"],
    look: { group: { cols: 3, rows: 3, borderPx: 2, shade: true } },
  };
  const result = mountSmoke.run(engine, { mechanic: "grid-deduction" }, { ui: uikit, config, checks: uichecks.run });
  assert.equal(result.ok, false);
  const failure = result.details.find((entry) => entry.code === "ui_shell_missing");
  assert.ok(failure, result.errors.join("; "));
  assert.match(failure.message, /not inside the frame's top bar \(#pp-difficulty\)/);
  assert.match(failure.message, /ui\.shell\(/, "the message names the fix");
});

test("mountsmoke and uichecks share the host id list, including the chrome slots (D64)", () => {
  assert.deepEqual(uichecks.HOST_IDS, mountSmoke.HOST_IDS);
  for (const id of ["game-surface", "game-score", "game-restart", "pp-shell", "pp-difficulty", "pp-hud", "pp-status", "pp-controls", "pp-overlay"]) {
    assert.ok(uichecks.HOST_IDS.includes(id), id);
  }
  const host = mountSmoke.makeDocument();
  assert.equal(host.document.getElementById("game-status"), null, "there is still no #game-status");
  assert.equal(host.document.getElementById("pp-shell"), host.shell);
});
