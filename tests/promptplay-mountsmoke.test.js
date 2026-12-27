const test = require("node:test");
const assert = require("node:assert/strict");
const mountSmoke = require("../promptplay/mountsmoke.js");
const contract = require("../promptplay/contract.js");
const uikit = require("../promptplay/uikit.js");
const uichecks = require("../promptplay/uichecks.js");
const schema = require("../promptplay/schema.js");
const generate = require("../promptplay/generate.js");

/**
 * The mount smoke (D59): mount an engine in a tiny fake DOM, pump frames and reject the defects the
 * pure-verb replay cannot see — a per-frame DOM rebuild, a mount that returns nothing, a stop()
 * that does not stop the frame loop.
 */

/** A small engine that builds its DOM once and only updates a node's text on interaction. */
function staticEngine() {
  return {
    mount(doc, win) {
      const surface = doc.getElementById("game-surface");
      const cell = doc.createElement("button");
      let count = 0;
      cell.addEventListener("click", () => {
        count += 1;
        cell.textContent = String(count);
      });
      surface.append(cell);
      let raf = win.requestAnimationFrame(function loop() {
        raf = win.requestAnimationFrame(loop);
      });
      return {
        getState: () => ({ count }),
        restart: () => { count = 0; cell.textContent = ""; },
        stop: () => { win.cancelAnimationFrame(raf); },
      };
    },
  };
}

/** The old reference shape: clear the surface and re-create the nodes on every frame. */
function rebuildingEngine() {
  return {
    mount(doc, win) {
      const surface = doc.getElementById("game-surface");
      let raf = null;
      function render() {
        surface.replaceChildren();
        const cell = doc.createElement("button");
        cell.textContent = "x";
        surface.append(cell);
      }
      function loop() {
        render();
        raf = win.requestAnimationFrame(loop);
      }
      render();
      raf = win.requestAnimationFrame(loop);
      return { getState: () => ({}), restart: () => {}, stop: () => { win.cancelAnimationFrame(raf); } };
    },
  };
}

test("the mount smoke accepts an engine that builds its DOM once and stops its loop", () => {
  const result = mountSmoke.run(staticEngine(), {});
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.equal(result.stats.stopped, true);
  assert.equal(result.stats.interactive, true, "a click changed the DOM");
  assert.ok(result.stats.nodes > 0);
});

test("the mount smoke rejects a click-input game whose controls do nothing", () => {
  const engine = {
    mount(doc, win) {
      const button = doc.createElement("button");
      button.textContent = "Play";
      doc.getElementById("game-surface").append(button);
      let raf = win.requestAnimationFrame(function loop() { raf = win.requestAnimationFrame(loop); });
      return { getState: () => ({ started: false }), restart() {}, stop() { win.cancelAnimationFrame(raf); } };
    },
  };
  const result = mountSmoke.run(engine, {}, { config: { input: "click" } });
  assert.equal(result.ok, false);
  assert.equal(result.stats.interactive, false);
  assert.ok(result.errors.some((line) => /click input did not change/.test(line)), result.errors.join("; "));
});

test("the mount smoke can exercise click handlers attached to the game surface", () => {
  const engine = {
    mount(doc, win) {
      let taps = 0;
      const surface = doc.getElementById("game-surface");
      surface.addEventListener("click", () => { taps += 1; });
      let raf = win.requestAnimationFrame(function loop() { raf = win.requestAnimationFrame(loop); });
      return { getState: () => ({ taps }), restart() {}, stop() { win.cancelAnimationFrame(raf); } };
    },
  };
  const result = mountSmoke.run(engine, {}, { config: { input: "click" } });
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.equal(result.stats.interactive, true);
});

test("the mount smoke drives and verifies a keyboard-input game", () => {
  const engine = {
    mount(doc, win) {
      let moves = 0;
      const label = doc.createElement("div");
      label.textContent = "0";
      doc.getElementById("game-surface").append(label);
      win.addEventListener("keydown", (event) => {
        if (event.key === "ArrowRight") {
          moves += 1;
          label.textContent = String(moves);
        }
      });
      let raf = win.requestAnimationFrame(function loop() { raf = win.requestAnimationFrame(loop); });
      return {
        getState: () => ({ moves }),
        restart() { moves = 0; label.textContent = "0"; },
        stop() { win.cancelAnimationFrame(raf); },
      };
    },
  };
  const result = mountSmoke.run(engine, {}, { config: { input: "keyboard" } });
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.equal(result.stats.interactive, true);
});

test("the mount smoke rejects the per-frame DOM rebuild the old reference shape taught", () => {
  const result = mountSmoke.run(rebuildingEngine(), {});
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((line) => /replaced between frames|re-creating/.test(line)),
    result.errors.join("; "),
  );
});

test("the mount smoke rejects a mount that returns nothing or has no mount", () => {
  const nothing = mountSmoke.run({ mount: () => undefined }, {});
  assert.equal(nothing.ok, false);
  assert.match(nothing.errors[0], /must return/);
  const none = mountSmoke.run({}, {});
  assert.equal(none.ok, false);
  assert.match(none.errors[0], /not a function/);
});

test("the mount smoke rejects a stop() that leaves the frame loop running", () => {
  const engine = {
    mount(doc, win) {
      let raf = win.requestAnimationFrame(function loop() {
        raf = win.requestAnimationFrame(loop);
      });
      return { getState: () => ({}), restart: () => {}, stop: () => {} };
    },
  };
  const result = mountSmoke.run(engine, {});
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => /did not stop the frame loop/.test(line)), result.errors.join("; "));
});

test("the fake host supports the DOM APIs generated engines commonly use (D62)", () => {
  const engine = {
    mount(doc, win) {
      const surface = doc.getElementById("game-surface");
      const node = doc.createElement("button");
      node.classList.add("cell", "selected");
      node.classList.remove("selected");
      node.classList.toggle("flagged", true);
      node.dataset.col = "3";
      node.setAttribute("data-row", "4");
      assert.equal(node.getAttribute("data-row"), "4");
      assert.equal(node.dataset.col, "3");
      const rect = node.getBoundingClientRect();
      assert.equal(rect.width, 0);
      assert.equal(node.offsetLeft, 0);
      assert.equal(typeof win.getComputedStyle(node).getPropertyValue, "function");
      surface.append(node);
      let raf = win.requestAnimationFrame(function loop() { raf = win.requestAnimationFrame(loop); });
      return { getState: () => ({}), restart: () => {}, stop: () => { win.cancelAnimationFrame(raf); } };
    },
  };
  const result = mountSmoke.run(engine, {});
  assert.equal(result.ok, true, result.errors.join("; "));
  // The fake host has exactly the three real document ids — no #game-status.
  const host = mountSmoke.makeDocument();
  assert.equal(host.document.getElementById("game-status"), null);
  assert.equal(host.document.getElementById("game-surface") !== null, true);
  assert.deepEqual(host.lookups.map((entry) => entry.id), ["game-status", "game-surface"]);
});

test("the mount smoke records host id lookups for the convention checks (D62)", () => {
  const engine = {
    mount(doc, win) {
      doc.getElementById("difficulty-selector");
      let raf = win.requestAnimationFrame(function loop() { raf = win.requestAnimationFrame(loop); });
      return { getState: () => ({}), restart: () => {}, stop: () => { win.cancelAnimationFrame(raf); } };
    },
  };
  let seen = null;
  const result = mountSmoke.run(engine, {}, {
    checks: (ctx) => {
      seen = ctx.host.lookups;
      return { failures: [] };
    },
  });
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.deepEqual(seen, [{ id: "difficulty-selector", found: false }]);
});

test("the reference shape passes the mount smoke and the contract version moved to v6", () => {
  assert.equal(contract.CONTRACT_VERSION, "engine-contract-6", "the shell-bound mount and the restart guarantee are part of the engine contract");
  assert.match(contract.CONTRACT_TEXT, /build the nodes ONCE inside mount\(\)/);
  assert.match(contract.CONTRACT_TEXT, /place\(state, value\)/);
  assert.match(contract.CONTRACT_TEXT, /respond to the configured click or keyboard input/);
  // The reference engine is a module body (no exports); evaluate it with the two constants the
  // server prepends in the real build and take its mount.
  const factory = new Function(
    "config",
    "manifest",
    `${contract.REFERENCE_ENGINE}\nreturn { mount, createState, start, tap, step, isFinished, score, summary };`,
  );
  const engine = factory({ maxSeconds: 60 }, { id: "ref-game" });
  const result = mountSmoke.run(engine, { name: "ref" });
  assert.equal(result.ok, true, result.errors.join("; "));
});

/** The reference cell engine evaluated with the real manifest/config, plus the two checks (D63). */
function cellEngine(body = contract.REFERENCE_CELL_ENGINE) {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const factory = new Function(
    "config",
    "manifest",
    `${body}\nreturn { mount, createState, start, tap, place, erase, withDifficulty, step, isFinished, score, summary };`,
  );
  return { engine: factory(config, manifest), manifest, config };
}

function runCellSmoke(body) {
  const { engine, manifest, config } = cellEngine(body);
  return mountSmoke.run(engine, manifest, {
    ui: uikit,
    config,
    checks: uichecks.run,
    interact: uichecks.interact,
  });
}

test("the click script opens the pad on an editable cell and writes the digit (D63)", () => {
  const result = runCellSmoke();
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.equal(result.stats.stopped, true);
});

test("the click script rejects an engine whose onCell never shows the pad (D63)", () => {
  const body = contract.REFERENCE_CELL_ENGINE.replace("else pad.show(node);", "else pad.hide();");
  assert.notEqual(body, contract.REFERENCE_CELL_ENGINE, "the fixture was patched");
  const result = runCellSmoke(body);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((line) => /ui_cell_interaction_failed/.test(line) && /did not open the digit pad/.test(line)),
    result.errors.join("; "),
  );
});

test("the click script rejects a pad whose digit click writes nothing (D63)", () => {
  const body = contract.REFERENCE_CELL_ENGINE.replace(
    "onDigit(digit) { state = place(state, Number(digit)); pad.hide(); render(); },",
    "onDigit(digit) { pad.hide(); },",
  );
  assert.notEqual(body, contract.REFERENCE_CELL_ENGINE, "the fixture was patched");
  const result = runCellSmoke(body);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((line) => /ui_cell_interaction_failed/.test(line) && /did not write it into the selected cell/.test(line)),
    result.errors.join("; "),
  );
});

test("the click script rejects a pad that opens on a given cell (D63)", () => {
  const body = contract.REFERENCE_CELL_ENGINE.replace(
    "return state.givens[index] ? { ...state, selected: null } : { ...state, selected: index };",
    "return { ...state, selected: index };",
  );
  assert.notEqual(body, contract.REFERENCE_CELL_ENGINE, "the fixture was patched");
  const result = runCellSmoke(body);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((line) => /ui_cell_interaction_failed/.test(line) && /given cell opened the digit pad/.test(line)),
    result.errors.join("; "),
  );
});

test("a click script that saw the game react covers the generic click-input check (D63 + v5)", () => {
  const engine = {
    mount(doc, win) {
      const button = doc.createElement("button");
      button.textContent = "Given";
      doc.getElementById("game-surface").append(button);
      let raf = win.requestAnimationFrame(function loop() { raf = win.requestAnimationFrame(loop); });
      let taps = 0;
      return {
        getState: () => ({ taps }),
        restart() {},
        stop() { win.cancelAnimationFrame(raf); },
        tap() { taps += 1; },
      };
    },
  };

  // The inert button still fails the click-input check when nothing scripted replaced it …
  const inert = mountSmoke.run(engine, {}, { config: { input: "click" } });
  assert.equal(inert.ok, false);
  assert.ok(inert.errors.some((line) => /click input did not change/.test(line)), inert.errors.join("; "));

  // … but a script that reported no failures and did nothing is not coverage either.
  const silent = mountSmoke.run(engine, {}, { config: { input: "click" }, interact: () => ({ failures: [] }) });
  assert.equal(silent.ok, false);
  assert.ok(silent.errors.some((line) => /click input did not change/.test(line)), silent.errors.join("; "));

  // A script that clicked real nodes and changed the state proves the click input on its own.
  const scripted = mountSmoke.run(engine, {}, {
    config: { input: "click" },
    interact: ({ handle }) => { handle.tap(); return { failures: [] }; },
  });
  assert.equal(scripted.ok, true, scripted.errors.join("; "));
  assert.equal(scripted.stats.interactive, true);
});

/** A minimal engine that renders `cells` board nodes and an optional score line. */
function boardEngine({ cells, score }) {
  return {
    mount(doc, win) {
      const surface = doc.getElementById("game-surface");
      const scoreEl = doc.getElementById("game-score");
      for (let index = 0; index < cells; index += 1) surface.append(doc.createElement("div"));
      if (score) scoreEl.textContent = score;
      let raf = win.requestAnimationFrame(function loop() {
        raf = win.requestAnimationFrame(loop);
      });
      return { getState: () => ({}), restart: () => {}, stop: () => { win.cancelAnimationFrame(raf); } };
    },
  };
}

test("the convention checks require a rendered board for sliding-blocks and falling-blocks (D63)", () => {
  const falling = { mechanic: "falling-blocks" };
  const fallingConfig = { board: { size: 200 } };

  const blank = mountSmoke.run(boardEngine({ cells: 1, score: "" }), falling, { config: fallingConfig, checks: uichecks.run });
  assert.equal(blank.ok, false);
  assert.ok(
    blank.errors.some((line) => /ui_grid_missing/.test(line) && /falling-blocks board of 10×20 = 200 cells/.test(line)),
    blank.errors.join("; "),
  );

  const noScore = mountSmoke.run(boardEngine({ cells: 200, score: "" }), falling, { config: fallingConfig, checks: uichecks.run });
  assert.equal(noScore.ok, false);
  assert.ok(noScore.errors.some((line) => /ui_score_missing/.test(line)), noScore.errors.join("; "));

  const good = mountSmoke.run(boardEngine({ cells: 200, score: "Lines: 0 · Score: 0" }), falling, {
    config: fallingConfig,
    checks: uichecks.run,
  });
  assert.equal(good.ok, true, good.errors.join("; "));

  const sliding = mountSmoke.run(boardEngine({ cells: 25, score: "" }), { mechanic: "sliding-blocks" }, {
    config: { board: { size: 20 } },
    checks: uichecks.run,
  });
  assert.equal(sliding.ok, true, sliding.errors.join("; "));

  const thin = mountSmoke.run(boardEngine({ cells: 10, score: "" }), { mechanic: "sliding-blocks" }, {
    config: { board: { size: 20 } },
    checks: uichecks.run,
  });
  assert.equal(thin.ok, false);
  assert.ok(thin.errors.some((line) => /sliding-blocks board of at least 20 cells/.test(line)), thin.errors.join("; "));
});

/**
 * A tiny timed engine (D66): runs to `over` at maxSeconds, stops the loop when the match ends, and
 * restarts the way the contract asks — reset the state, re-arm the loop. Each flag breaks one half.
 */
function timedEngine({ resetOnRestart = true, rearmLoop = true, maxSeconds = 0.5 } = {}) {
  return {
    mount(doc, win) {
      let state = { phase: "running", elapsed: 0, maxSeconds };
      let raf = null;
      let last = null;
      let stopped = false;
      function loop(time) {
        if (stopped) return;
        if (last === null) last = time;
        const dt = Math.min(0.05, (time - last) / 1000);
        last = time;
        const elapsed = Math.min(state.maxSeconds, state.elapsed + dt);
        state = { ...state, elapsed, phase: elapsed >= state.maxSeconds ? "over" : "running" };
        if (state.phase !== "over") raf = win.requestAnimationFrame(loop);
      }
      function restart() {
        if (resetOnRestart) state = { phase: "running", elapsed: 0, maxSeconds };
        last = null;
        if (stopped || !rearmLoop) return;
        if (raf) win.cancelAnimationFrame(raf);
        raf = win.requestAnimationFrame(loop);
      }
      raf = win.requestAnimationFrame(loop);
      return {
        getState: () => state,
        restart,
        stop() { stopped = true; if (raf) win.cancelAnimationFrame(raf); },
      };
    },
  };
}

test("the mount smoke runs the match out and requires restart() to reset it and re-arm the loop (D66)", () => {
  assert.equal(mountSmoke.CODES.RESTART_NOT_RESETTING, "restart_not_resetting");
  assert.equal(mountSmoke.CODES.LOOP_NOT_REARMED, "loop_not_rearmed");

  const good = mountSmoke.run(timedEngine(), { name: "timed" });
  assert.equal(good.ok, true, good.errors.join("; "));
  assert.equal(good.stats.loop, true);
  assert.equal(good.stats.stopped, true);
  assert.equal(good.stats.ranOut, true, "the run-out reached the deadline before restart()");

  // restart() that leaves the finished match in place.
  const stuck = mountSmoke.run(timedEngine({ resetOnRestart: false }), { name: "timed" });
  assert.equal(stuck.ok, false);
  const stuckDetail = stuck.details.find((entry) => entry.code === "restart_not_resetting");
  assert.ok(stuckDetail, stuck.errors.join("; "));
  assert.match(stuckDetail.message, /still finished after restart\(\)/);

  // restart() that resets the state but never requests the next frame.
  const dead = mountSmoke.run(timedEngine({ rearmLoop: false }), { name: "timed" });
  assert.equal(dead.ok, false);
  const deadDetail = dead.details.find((entry) => entry.code === "loop_not_rearmed");
  assert.ok(deadDetail, dead.errors.join("; "));
  assert.match(deadDetail.message, /the finished match stopped it/);

  // A long match is still run out: the budget covers a 15-minute one (the sample design's default),
  // so a restart that leaves a 900-second match finished is caught like a short one. A flat
  // 6000-frame cap stopped the pump at 300 s and let this engine through.
  const long = mountSmoke.run(timedEngine({ resetOnRestart: false, maxSeconds: 900 }), { name: "timed" });
  assert.equal(long.ok, false);
  assert.ok(long.details.find((entry) => entry.code === "restart_not_resetting"), long.errors.join("; "));
  assert.ok(long.stats.pumped >= 18000, `pumped ${long.stats.pumped} frames to reach the deadline`);
  assert.equal(long.stats.ranOut, true);
});

test("the fake DOM bubbles a click and matches [data-cell] in closest() (D63)", () => {
  const host = mountSmoke.makeDocument();
  const board = host.document.createElement("div");
  const cell = host.document.createElement("button");
  cell.setAttribute("data-cell", "1,0");
  const seen = [];
  board.addEventListener("click", (event) => {
    seen.push({ target: event.target === cell, current: event.currentTarget === board });
    const found = event.target.closest("[data-cell]");
    if (found) found.textContent = "5";
  });
  board.append(cell);
  host.surface.append(board);
  cell.click();
  assert.equal(cell.textContent, "5", "the delegated handler found the cell through the bubbled event");
  assert.deepEqual(seen, [{ target: true, current: true }]);
  assert.equal(board.querySelector("[data-cell]"), cell);
  assert.equal(board.querySelectorAll("button[data-cell]").length, 1);

  let rootSaw = false;
  host.surface.addEventListener("click", () => { rootSaw = true; });
  cell.addEventListener("click", (event) => event.stopPropagation());
  cell.click();
  assert.equal(rootSaw, false, "stopPropagation ends the bubble");
});

