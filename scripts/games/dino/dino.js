/**
 * Dino Run — a built-in, browser-hosted fallback game.
 *
 * Contract: docs/promptplay-platform.md §4 "Client (browser) runtime API" (`runtime: "browser-1"`,
 * `host: "browser"`). This mirrors the server contract's discipline, not its shape: a real-time
 * runner advances with `step(state, dt, rng)` every frame instead of the turn-based `applyMove`.
 *
 *   createState()        -> state (ready)
 *   start(state)         -> state (running)
 *   jump(state)          -> state (hops only while grounded)
 *   step(state, dt, rng) -> state (gravity, obstacles, scoring, collision)
 *   isFinished(state)    -> boolean
 *   score(state)         -> integer for the HUD / result
 *   summary(state)       -> result for the round-end card
 *
 * Time (`dt`) and randomness (`rng`) are always passed in — no `Date.now()` / `Math.random()`
 * inside the rules (D6). That keeps a whole run reproducible from a seeded `rng` in a few
 * milliseconds of `node --test`. The clock and `Math.random` live only in `mount()`.
 *
 * The UMD wrapper lets the same file be `require`d by tests and loaded as a plain `<script>` on
 * `/dino` (the site runs without a bundler, like `scripts/room.js`).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanDino = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const RUNTIME_API = "browser-1";

  /** Metadata the catalogue lists; kept identical to scripts/games/catalog.js (test-guarded). */
  const manifest = {
    id: "dino",
    host: "browser",
    runtime: RUNTIME_API,
    name: "Dino Run",
    summary: "Jump over obstacles and chase a high score in a solo browser run.",
    author: { type: "builtin", id: "fyelan" },
    players: { min: 1, max: 1 },
    mode: "solo",
  };

  /** Tuning. Lengths are in the fixed logical stage (720×240), scaled to the screen in mount(). */
  const CONFIG = {
    width: 720,
    height: 240,
    groundY: 200,
    playerX: 60,
    playerW: 44,
    playerH: 47,
    gravity: 2200,
    jumpV: 760,
    speedMin: 320,
    speedMax: 900,
    speedGain: 22, // px/s gained per elapsed second → reaches speedMax in ~26 s
    maxDt: 0.05, // clamp long frames so a tab switch cannot tunnel through an obstacle
    spawnGapMin: 300,
    spawnGapMax: 520,
    obstacleWMin: 20,
    obstacleWMax: 34,
    obstacleHMin: 30,
    obstacleHMax: 55,
    clearedBonus: 20, // points for clearing one obstacle
    distanceFactor: 0.01, // distance (px) → score
    collisionInset: 4,
  };

  /**
   * A short chiptune loop: an A-minor arpeggio over a I–VI–III–VII bass, plus a hat on the off-beats.
   * Pure data + a Hz helper — the audio graph and clock live in `mount()` only, so nothing here needs
   * a browser to test. MIDI note numbers; `null` means "rest".
   */
  const MUSIC = {
    step: 0.13, // seconds per step; 16 steps ≈ 2.1 s loop
    bass: [45, null, null, null, 41, null, null, null, 48, null, null, null, 43, null, null, null],
    lead: [69, 72, 76, 72, 65, 69, 72, 69, 72, 76, 79, 76, 67, 71, 74, 71],
    hat: [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1],
  };

  function hz(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function speedFor(elapsed) {
    return Math.min(CONFIG.speedMax, CONFIG.speedMin + elapsed * CONFIG.speedGain);
  }

  function rand(rng, lo, hi) {
    return lo + rng() * (hi - lo);
  }

  /** Axis-aligned overlap, shrunk by `inset` on every side so a graze forgives. */
  function rectsCollide(a, b, inset = 0) {
    const ax = a.x + inset;
    const ay = a.y + inset;
    const aw = a.w - inset * 2;
    const ah = a.h - inset * 2;
    const bx = b.x + inset;
    const by = b.y + inset;
    const bw = b.w - inset * 2;
    const bh = b.h - inset * 2;
    return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
  }

  function createState() {
    return {
      gameId: manifest.id,
      phase: "ready", // ready → running → over
      player: { x: CONFIG.playerX, y: CONFIG.groundY - CONFIG.playerH, vy: 0, grounded: true },
      obstacles: [], // { x, y, w, h, passed }
      elapsed: 0,
      distance: 0,
      score: 0,
      cleared: 0,
      nextSpawn: CONFIG.spawnGapMin,
      finishedAt: null,
    };
  }

  function start(state) {
    if (state.phase !== "ready") return state;
    return { ...state, phase: "running" };
  }

  /** Any input while running and grounded hops; while ready it also starts the run. */
  function jump(state) {
    const next = state.phase === "ready" ? start(state) : state;
    if (next.phase !== "running" || !next.player.grounded) return next;
    return { ...next, player: { ...next.player, vy: -CONFIG.jumpV, grounded: false } };
  }

  function isFinished(state) {
    return state.phase === "over";
  }

  function score(state) {
    return Math.floor(state.score);
  }

  /** Advance one frame. Pure: same inputs (+ same rng) give the same output. */
  function step(state, dt, rng) {
    if (state.phase !== "running" || !(dt > 0)) return state;
    if (typeof rng !== "function") throw new TypeError("step requires an rng function");

    const delta = Math.min(dt, CONFIG.maxDt);
    const elapsed = state.elapsed + delta;
    const speed = speedFor(elapsed);

    // Player physics.
    let vy = state.player.vy + CONFIG.gravity * delta;
    let y = state.player.y + state.player.vy * delta;
    const floor = CONFIG.groundY - CONFIG.playerH;
    let grounded = false;
    if (y >= floor) {
      y = floor;
      vy = 0;
      grounded = true;
    }

    // Obstacles scroll left.
    const obstacles = state.obstacles.map((o) => ({ ...o, x: o.x - speed * delta }));

    // Distance + per-obstacle points.
    let gained = speed * delta * CONFIG.distanceFactor;
    let cleared = state.cleared;
    for (const o of obstacles) {
      if (!o.passed && o.x + o.w < CONFIG.playerX) {
        o.passed = true;
        cleared += 1;
        gained += CONFIG.clearedBonus;
      }
    }

    // Spawn (gap grows with speed so it always stays jumpable).
    let nextSpawn = state.nextSpawn - speed * delta;
    if (nextSpawn <= 0) {
      const w = rand(rng, CONFIG.obstacleWMin, CONFIG.obstacleWMax);
      const h = rand(rng, CONFIG.obstacleHMin, CONFIG.obstacleHMax);
      obstacles.push({ x: CONFIG.width + w, y: CONFIG.groundY - h, w, h, passed: false });
      nextSpawn = rand(rng, CONFIG.spawnGapMin, CONFIG.spawnGapMax) * (speed / CONFIG.speedMin);
    }

    const visible = obstacles.filter((o) => o.x + o.w > -60);

    // Collision ends the run.
    const playerRect = { x: CONFIG.playerX, y, w: CONFIG.playerW, h: CONFIG.playerH };
    const over = visible.some((o) => rectsCollide(playerRect, o, CONFIG.collisionInset));

    return {
      ...state,
      phase: over ? "over" : "running",
      player: { ...state.player, y, vy, grounded },
      obstacles: visible,
      elapsed,
      distance: state.distance + speed * delta,
      score: state.score + gained,
      cleared,
      nextSpawn,
      finishedAt: over ? elapsed : null,
    };
  }

  function summary(state) {
    return {
      gameId: manifest.id,
      score: score(state),
      cleared: state.cleared,
      distance: Math.floor(state.distance),
      durationMs: Math.round((state.finishedAt ?? state.elapsed) * 1000),
    };
  }

  const api = {
    RUNTIME_API,
    manifest,
    CONFIG,
    speedFor,
    rectsCollide,
    createState,
    start,
    jump,
    step,
    isFinished,
    score,
    summary,
    MUSIC,
    hz,
  };

  function roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  /** The only part that needs a DOM: rendering, input, the guide, pause and the round-end card. */
  function mount(doc, win) {
    const canvas = doc.getElementById("dino-canvas");
    if (!canvas || typeof canvas.getContext !== "function") return { getState: () => null };

    const ctx = canvas.getContext("2d");

    const scoreEl = doc.getElementById("dino-score");
    const bestEl = doc.getElementById("dino-best");
    const guide = doc.getElementById("dino-guide");
    const result = doc.getElementById("dino-result");
    const resultScore = doc.getElementById("dino-result-score");
    const restartBtn = doc.getElementById("dino-restart");
    const jumpBtn = doc.getElementById("dino-jump");
    const stage = doc.getElementById("dino-stage") || canvas;
    const soundBtn = doc.getElementById("dino-sound");
    const i18n = win.FyelanI18n;
    const t = (key) => (i18n ? i18n.translate(doc.documentElement.lang, key) : key);

    const dpr = Math.max(1, Math.min(3, win.devicePixelRatio || 1));
    canvas.width = CONFIG.width * dpr;
    canvas.height = CONFIG.height * dpr;
    canvas.style.aspectRatio = `${CONFIG.width} / ${CONFIG.height}`;
    ctx.scale(dpr, dpr);

    function readColors() {
      const cs = win.getComputedStyle(doc.documentElement);
      const get = (name, fallback) => (cs.getPropertyValue(name) || "").trim() || fallback;
      return {
        accent: get("--accent", "#e85d3f"),
        muted: get("--text-muted", "#5e687b"),
        border: get("--border", "#e6eaf1"),
        stage: get("--bg-muted", "#f6f8fc"),
        text: get("--text", "#172033"),
      };
    }

    let colors = readColors();
    let state = createState();
    let best = 0;
    let last = 0;
    let paused = false;
    let raf = 0;
    const rng = win.Math.random;

    // ── Audio: a synthesized chiptune loop + SFX, created on the first user gesture ──
    // No asset files and no network: oscillators + a noise buffer, so it works offline like the
    // rest of this fallback game.
    const MUSIC_GAIN = 0.3;
    let soundOn = true;
    let audio = null;
    let musicOn = false;
    let musicTimer = 0;
    let musicIndex = 0;
    let nextNoteTime = 0;

    function ensureAudio() {
      if (audio) return audio;
      const AC = win.AudioContext || win.webkitAudioContext;
      if (!AC) return null;
      const ac = new AC();
      const master = ac.createGain();
      master.gain.value = 0.85;
      master.connect(ac.destination);
      const music = ac.createGain();
      music.gain.value = MUSIC_GAIN;
      music.connect(master);
      const sfx = ac.createGain();
      sfx.gain.value = 0.9;
      sfx.connect(master);
      const noise = ac.createBuffer(1, Math.floor(ac.sampleRate * 0.5), ac.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
      audio = { ac, master, music, sfx, noise };
      return audio;
    }

    function tone(dest, freq, time, dur, type, vol) {
      const ac = audio.ac;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, time);
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(vol, time + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      osc.connect(gain).connect(dest);
      osc.start(time);
      osc.stop(time + dur + 0.02);
    }

    function scheduleStep(index, time) {
      const bass = MUSIC.bass[index % MUSIC.bass.length];
      if (bass != null) tone(audio.music, hz(bass), time, MUSIC.step * 3.4, "triangle", 0.5);
      const lead = MUSIC.lead[index % MUSIC.lead.length];
      if (lead != null) tone(audio.music, hz(lead), time, MUSIC.step * 0.9, "square", 0.16);
      if (MUSIC.hat[index % MUSIC.hat.length]) {
        const ac = audio.ac;
        const src = ac.createBufferSource();
        src.buffer = audio.noise;
        const hp = ac.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 6000;
        const gain = ac.createGain();
        gain.gain.setValueAtTime(0.12, time);
        gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
        src.connect(hp).connect(gain).connect(audio.music);
        src.start(time);
        src.stop(time + 0.06);
      }
    }

    // Lookahead scheduler: schedule a fraction of a second ahead so playback never stutters.
    function tickMusic() {
      const a = audio;
      if (!a || !musicOn || !soundOn || paused) return;
      while (nextNoteTime < a.ac.currentTime + 0.12) {
        scheduleStep(musicIndex, nextNoteTime);
        nextNoteTime += MUSIC.step;
        musicIndex = (musicIndex + 1) % MUSIC.lead.length;
      }
    }

    function startMusic() {
      if (!soundOn) return;
      const a = ensureAudio();
      if (!a) return;
      if (a.ac.state === "suspended") a.ac.resume();
      a.music.gain.setTargetAtTime(MUSIC_GAIN, a.ac.currentTime, 0.02);
      if (musicOn) return;
      musicOn = true;
      musicIndex = 0;
      nextNoteTime = a.ac.currentTime + 0.06;
      if (!musicTimer) musicTimer = win.setInterval(tickMusic, 25);
    }

    function stopMusic() {
      musicOn = false;
      if (musicTimer) {
        win.clearInterval(musicTimer);
        musicTimer = 0;
      }
    }

    function playJump() {
      if (!soundOn) return;
      const a = ensureAudio();
      if (!a) return;
      const now = a.ac.currentTime;
      const osc = a.ac.createOscillator();
      const gain = a.ac.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.12);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.45, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
      osc.connect(gain).connect(a.sfx);
      osc.start(now);
      osc.stop(now + 0.18);
    }

    function playCrash() {
      if (!soundOn) return;
      const a = ensureAudio();
      if (!a) return;
      const now = a.ac.currentTime;

      const src = a.ac.createBufferSource();
      src.buffer = a.noise;
      const hp = a.ac.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 900;
      const ng = a.ac.createGain();
      ng.gain.setValueAtTime(0.6, now);
      ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
      src.connect(hp).connect(ng).connect(a.sfx);
      src.start(now);
      src.stop(now + 0.36);

      const osc = a.ac.createOscillator();
      const og = a.ac.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.exponentialRampToValueAtTime(60, now + 0.3);
      og.gain.setValueAtTime(0.0001, now);
      og.gain.exponentialRampToValueAtTime(0.4, now + 0.01);
      og.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
      osc.connect(og).connect(a.sfx);
      osc.start(now);
      osc.stop(now + 0.32);
    }

    function playJingle() {
      if (!soundOn) return;
      const a = ensureAudio();
      if (!a) return;
      const now = a.ac.currentTime;
      [660, 550, 440].forEach((f, i) => tone(a.sfx, f, now + i * 0.14, 0.13, "square", 0.4));
    }

    function updateSoundButton() {
      if (!soundBtn) return;
      const key = soundOn ? "dino.soundOn" : "dino.soundOff";
      soundBtn.dataset.i18n = key;
      soundBtn.textContent = t(key);
      soundBtn.setAttribute("aria-pressed", String(soundOn));
    }

    function toggleSound() {
      soundOn = !soundOn;
      if (soundOn) {
        if (state.phase === "running") startMusic();
      } else {
        stopMusic();
        if (audio) audio.music.gain.setTargetAtTime(0, audio.ac.currentTime, 0.02);
      }
      updateSoundButton();
    }

    function updateHud() {
      if (scoreEl) scoreEl.textContent = String(score(state));
      if (bestEl) bestEl.textContent = String(best);
    }

    function draw() {
      ctx.clearRect(0, 0, CONFIG.width, CONFIG.height);
      ctx.fillStyle = colors.stage;
      ctx.fillRect(0, 0, CONFIG.width, CONFIG.height);

      // Ground line + scrolling ticks for a sense of speed.
      const gy = CONFIG.groundY + 1;
      ctx.strokeStyle = colors.border;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(CONFIG.width, gy);
      ctx.stroke();
      const offset = state.distance % 40;
      ctx.beginPath();
      for (let x = -offset; x < CONFIG.width; x += 40) {
        ctx.moveTo(x, gy + 6);
        ctx.lineTo(x + 14, gy + 6);
      }
      ctx.stroke();

      ctx.fillStyle = colors.muted;
      for (const o of state.obstacles) {
        roundRect(ctx, o.x, o.y, o.w, o.h, 4);
        ctx.fill();
      }

      const p = state.player;
      ctx.fillStyle = colors.accent;
      roundRect(ctx, p.x, p.y, CONFIG.playerW, CONFIG.playerH, 9);
      ctx.fill();
      ctx.fillStyle = colors.stage;
      ctx.beginPath();
      ctx.arc(p.x + CONFIG.playerW - 13, p.y + 14, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    function finish() {
      best = Math.max(best, score(state));
      if (resultScore) resultScore.textContent = String(score(state));
      if (result) result.hidden = false;
      stopMusic();
      playCrash();
      playJingle();
      updateHud();
      // A finished run is a solo score, not a win or loss (D21): report it so the profile can show
      // the best score without distorting a head-to-head win rate. Silent when signed out/offline.
      if (win.FyelanProfile) {
        win.FyelanProfile.record({ gameId: "dino", result: "run", score: score(state) });
      }
    }

    function begin() {
      if (guide) guide.hidden = true;
      if (result) result.hidden = true;
      startMusic();
      state = jump(start(state));
      if (state.phase === "running") playJump();
      updateHud();
    }

    function restart() {
      if (result) result.hidden = true;
      state = start(createState());
      last = 0;
      startMusic();
      updateHud();
    }

    /** Jump, but only chirp when a hop actually happens (not a mid-air key or a blocked input). */
    function hop() {
      const canHop = state.phase === "running" && state.player.grounded;
      state = jump(state);
      if (canHop) playJump();
    }

    function press() {
      if (guide && !guide.hidden) return begin();
      if (state.phase === "over") {
        restart();
        return hop();
      }
      if (state.phase === "ready") return begin();
      hop();
    }

    function frame(ts) {
      raf = win.requestAnimationFrame(frame);
      if (!last) last = ts;
      const dt = (ts - last) / 1000;
      last = ts;
      if (!paused && state.phase === "running") {
        state = step(state, dt, rng);
        if (state.phase === "over") finish();
      }
      draw();
      updateHud();
    }

    function onKey(event) {
      const k = event.key;
      if (["Shift", "Control", "Alt", "Meta", "Tab"].includes(k)) return;
      if ([" ", "Spacebar", "ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(k)) {
        event.preventDefault();
      }
      press();
    }

    win.addEventListener("keydown", onKey);
    stage.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      press();
    });
    if (jumpBtn) {
      jumpBtn.addEventListener("click", (event) => {
        press();
        if (event.currentTarget.blur) event.currentTarget.blur();
      });
    }
    if (restartBtn) {
      restartBtn.addEventListener("click", (event) => {
        restart();
        begin();
        if (event.currentTarget.blur) event.currentTarget.blur();
      });
    }
    if (soundBtn) {
      soundBtn.addEventListener("click", (event) => {
        toggleSound();
        if (event.currentTarget.blur) event.currentTarget.blur();
      });
    }

    // Pause the clock and the audio together when the tab is hidden or the window loses focus.
    function setPaused(value) {
      paused = value;
      last = 0;
      if (!audio) return;
      if (value) {
        if (audio.ac.state === "running") audio.ac.suspend();
      } else {
        if (audio.ac.state === "suspended") audio.ac.resume();
        nextNoteTime = audio.ac.currentTime + 0.06;
      }
    }

    doc.addEventListener("visibilitychange", () => setPaused(doc.hidden));
    win.addEventListener("blur", () => setPaused(true));
    win.addEventListener("focus", () => setPaused(false));

    if (win.MutationObserver) {
      new win.MutationObserver(() => {
        colors = readColors();
      }).observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }

    updateHud();
    updateSoundButton();
    raf = win.requestAnimationFrame(frame);

    return { getState: () => state, press, restart, toggleSound };
  }

  api.mount = mount;


  return api;
});

if (typeof window !== "undefined" && window.FyelanDino && window.FyelanDino.mount) {
  window.FyelanDino.mount(document, window);
}
