/**
 * The build layer (D47): a confirmed design → a *portable, tested build artifact*.
 *
 * `generatePackage` already produces a runnable package; this module turns it into something the
 * pipeline can keep: the engine as a standalone ESM file, a content-addressed `buildId`, and a test
 * report. The report is the acceptance gate — the contract (`validatePackage`) and a deterministic
 * golden replay — so "the build works" is a fact with a hash, not a claim.
 *
 * What the replay proves: the same seed + the same inputs give the same state. That is what makes a
 * later fork/upgrade comparable, and what lets the emitted module be checked against the in-process
 * engine (a test imports the source and compares the hash; drift is a red test, not a surprise).
 *
 * UMD; pure apart from WebCrypto (SHA-256, available in the Worker and Node), so `node --test` can
 * exercise it directly.
 */
(function (root, factory) {
  const api = factory(
    typeof module !== "undefined" ? require("./generate.js") : root.FyelanPromptPlayGenerate,
    typeof module !== "undefined" ? require("./review.js") : root.FyelanPromptPlayReview,
  );
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayBuild = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (generate, review) {
  /** A fixed-seed LCG: the replay is reproducible without any global randomness (D6). */
  function seeded(seed = 7) {
    let index = seed;
    return () => {
      index = (index * 1103515245 + 12345) & 0x7fffffff;
      return index / 0x7fffffff;
    };
  }

  /** SHA-256 hex of a string, via WebCrypto (the Worker and Node both provide it). */
  async function sha256(value) {
    const bytes = new TextEncoder().encode(String(value));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  /**
   * Play a fixed script against an engine. The script is chosen by the verbs the engine exposes, so
   * the in-process engine and an imported emitted module take exactly the same path.
   * Returns `{ ok, mechanic, frames, state }` (or `{ ok:false, mechanic, error }`).
   */
  function replay(engine) {
    const mechanic = typeof engine.place === "function"
      ? "sudoku"
      : typeof engine.softDrop === "function"
        ? "falling-blocks"
        : typeof engine.move === "function" ? "sliding-blocks" : "tap";
    try {
      let state = engine.start(engine.createState());
      let frames = 0;
      if (mechanic === "sudoku") {
        // Medium has the classic board's blanks at (2,0) and (3,0); place the solution digits.
        state = engine.withDifficulty(state, "medium");
        state = engine.tap(state, 2, 0);
        state = engine.place(state, 4);
        state = engine.tap(state, 3, 0);
        state = engine.place(state, 6);
        for (let index = 0; index < 10; index += 1) {
          state = engine.step(state, 0.05);
          frames += 1;
        }
      } else if (mechanic === "falling-blocks") {
        const rng = seeded(7);
        for (let index = 0; index < 200; index += 1) {
          state = engine.step(state, 0.05, rng);
          frames += 1;
        }
      } else if (mechanic === "sliding-blocks") {
        state = engine.move(state, "soldier-1", 0, 1);
        state = engine.move(state, "soldier-1", 1, 0);
        state = engine.tap(state, 2, 4);
        for (let index = 0; index < 10; index += 1) {
          state = engine.step(state, 0.05);
          frames += 1;
        }
      } else {
        state = engine.tap(state);
        state = engine.tap(state);
        for (let index = 0; index < 10; index += 1) {
          state = engine.step(state, 0.05, seeded(3));
          frames += 1;
        }
      }
      return { ok: true, mechanic, frames, state };
    } catch (error) {
      return { ok: false, mechanic, error: String((error && error.message) || error) };
    }
  }

  /** The replay plus its content hash — what the build report stores and a test compares. */
  async function replayHash(engine) {
    const played = replay(engine);
    if (!played.ok) return played;
    return {
      ok: true,
      mechanic: played.mechanic,
      frames: played.frames,
      hash: await sha256(JSON.stringify(played.state)),
    };
  }

  /**
   * Build a confirmed spec. `{ ok, status, buildId, specHash, manifest, ui, engineSource, report }`;
   * a refused design is `{ ok:false, status:"refused", reason }` (the confirm gate, mirrored).
   */
  async function build(spec) {
    const result = generate.generatePackage(spec);
    if (!result.ok) {
      return {
        ok: false,
        status: "refused",
        reason: result.reason || "the design is not complete",
        errors: result.errors || [],
      };
    }
    const pkg = result.package;
    const contract = generate.validatePackage(pkg);
    const played = await replayHash(pkg.engine);
    const report = {
      ok: contract.ok && played.ok === true,
      engineKind: pkg.engineKind || "generic",
      contract: contract.errors,
      replay: {
        ok: played.ok === true,
        mechanic: played.mechanic,
        frames: played.frames || 0,
        hash: played.hash || null,
        ...(played.ok ? {} : { error: played.error }),
      },
      review: review.assess(spec).findings,
      generatorVersion: generate.GENERATOR_VERSION,
    };
    const specHash = await sha256(JSON.stringify(spec));
    const sourceHash = await sha256(pkg.engineSource);
    // A build id pins the design, the emitted code and the generator: any of them changing is a new build.
    const buildId = await sha256(`${specHash}:${sourceHash}:${generate.GENERATOR_VERSION}`);
    return {
      ok: report.ok,
      status: report.ok ? "tested" : "failed",
      buildId,
      specHash,
      manifest: pkg.manifest,
      ui: pkg.ui,
      engineSource: pkg.engineSource,
      report,
    };
  }

  /** The build's files, in the shape a download/code endpoint returns. */
  function files(result) {
    if (!result || !result.ok) return [];
    return [
      { name: "engine.js", language: "javascript", content: result.engineSource },
      { name: "manifest.json", language: "json", content: JSON.stringify(result.manifest, null, 2) },
      { name: "ui.json", language: "json", content: JSON.stringify(result.ui, null, 2) },
      { name: "test-report.json", language: "json", content: JSON.stringify(result.report, null, 2) },
    ];
  }

  return { GENERATOR_VERSION: generate.GENERATOR_VERSION, seeded, sha256, replay, replayHash, build, files };
});
