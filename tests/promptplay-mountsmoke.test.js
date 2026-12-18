const test = require("node:test");
const assert = require("node:assert/strict");
const mountSmoke = require("../promptplay/mountsmoke.js");
const contract = require("../promptplay/contract.js");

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

test("the reference shape passes the mount smoke and the contract version moved to v5", () => {
  assert.equal(contract.CONTRACT_VERSION, "engine-contract-5", "the generic input smoke is part of the engine contract");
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
