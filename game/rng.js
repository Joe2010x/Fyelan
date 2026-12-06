/**
 * Deterministic pseudo-random numbers.
 *
 * Decision D6 in docs/engineering-notes.md: nothing in the rules or the room code may call
 * Math.random(). Every shuffle comes from a seed, so a failing test can be replayed exactly and
 * a match can be reconstructed from its seed alone.
 */

/** mulberry32 — 32-bit, tiny, and good enough for picking colours. */
function createRng(seed) {
  let state = Number(seed) >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer in [0, max). */
function intBelow(rng, max) {
  return Math.floor(rng() * max);
}

module.exports = { createRng, intBelow };
