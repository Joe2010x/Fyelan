/**
 * A tiny synthesized sound-effects kit for the room page (Code Breaker, room Gomoku).
 *
 * No asset files and no network — only oscillators, so it works offline and keeps the page
 * dependency-free (the same trick the solo Dino/Gomoku games use). The cue table is pure and
 * exported for `node --test`; `create()` is the only part that touches WebAudio / `localStorage`.
 *
 *   FyelanGameAudio.create(win) -> { unlock, play, setMuted, isMuted, toggle }
 *   play("exact")  // exact / misplaced / miss / pick / submit / solved / win / lose
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanGameAudio = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const STORAGE_KEY = "fyelan:muted";

  /**
   * cue -> list of notes `[frequencyHz, startOffsetSec, durationSec, waveform, volume]`. A "jingle"
   * is just several notes at increasing offsets, so one `play()` schedules the whole phrase.
   */
  const CUES = {
    pick: [[660, 0, 0.05, "sine", 0.22]],
    submit: [[440, 0, 0.07, "triangle", 0.28]],
    exact: [
      [880, 0, 0.08, "square", 0.32],
      [1175, 0.06, 0.1, "square", 0.28],
    ],
    misplaced: [[587, 0, 0.09, "triangle", 0.3]],
    miss: [[200, 0, 0.13, "sine", 0.26]],
    solved: [
      [784, 0, 0.1, "square", 0.34],
      [1046, 0.09, 0.16, "square", 0.3],
    ],
    win: [
      [523, 0, 0.14, "square", 0.4],
      [659, 0.13, 0.14, "square", 0.4],
      [784, 0.26, 0.14, "square", 0.4],
      [1046, 0.39, 0.24, "square", 0.4],
    ],
    lose: [
      [440, 0, 0.16, "triangle", 0.34],
      [392, 0.14, 0.16, "triangle", 0.34],
      [311, 0.28, 0.22, "triangle", 0.28],
    ],
  };

  /** The notes for a cue, or an empty list for an unknown one (a bad cue must never throw). */
  function cueNotes(cue) {
    return CUES[cue] || [];
  }

  function create(win) {
    const AudioCtor = win && (win.AudioContext || win.webkitAudioContext);
    const storage = win && win.localStorage;

    let ac = null;
    let master = null;
    let muted = false;
    try {
      muted = storage ? storage.getItem(STORAGE_KEY) === "1" : false;
    } catch {
      muted = false;
    }

    function ensure() {
      if (muted) return null;
      if (ac) return ac;
      if (!AudioCtor) return null;
      ac = new AudioCtor();
      master = ac.createGain();
      master.gain.value = 0.18; // keep the whole kit gentle under a page
      master.connect(ac.destination);
      return ac;
    }

    /** Call from a user gesture so the browser lets the context start. */
    function unlock() {
      const ctx = ensure();
      if (ctx && ctx.state === "suspended") ctx.resume();
    }

    function play(cue) {
      const ctx = ensure();
      if (!ctx) return;
      if (ctx.state === "suspended") ctx.resume();
      const start = ctx.currentTime + 0.01;
      for (const [freq, offset, dur, type, vol] of cueNotes(cue)) {
        const at = start + offset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, at);
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(vol, at + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
        osc.connect(gain).connect(master);
        osc.start(at);
        osc.stop(at + dur + 0.02);
      }
    }

    function setMuted(value) {
      muted = Boolean(value);
      try {
        if (storage) storage.setItem(STORAGE_KEY, muted ? "1" : "0");
      } catch {
        /* private browsing: the preference simply does not persist */
      }
      return muted;
    }

    return {
      unlock,
      play,
      setMuted,
      isMuted: () => muted,
      toggle: () => setMuted(!muted),
    };
  }

  return { CUES, cueNotes, create, STORAGE_KEY };
});
