const test = require("node:test");
const assert = require("node:assert/strict");

const audio = require("../scripts/game-audio.js");

function memoryStorage(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

test("every cue has well-formed notes and an unknown cue is empty", () => {
  for (const cue of Object.keys(audio.CUES)) {
    const notes = audio.cueNotes(cue);
    assert.ok(notes.length > 0, `${cue} should have notes`);
    for (const note of notes) {
      assert.equal(note.length, 5, `${cue}: a note is [freq, offset, dur, type, vol]`);
      assert.ok(note[0] > 0, `${cue}: frequency must be positive`);
      assert.ok(note[2] > 0, `${cue}: duration must be positive`);
    }
  }
  assert.deepEqual(audio.cueNotes("nobody-knows-this-cue"), []);
});

test("the kit is safe without WebAudio and remembers the mute choice", () => {
  const storage = memoryStorage();
  const kit = audio.create({ localStorage: storage }); // no AudioContext -> silent, never throws
  assert.equal(kit.isMuted(), false);

  // These must be no-ops, not exceptions, on a browser-less runtime.
  kit.play("win");
  kit.unlock();

  assert.equal(kit.toggle(), true);
  assert.equal(kit.isMuted(), true);
  assert.equal(storage.getItem(audio.STORAGE_KEY), "1");

  const reloaded = audio.create({ localStorage: storage });
  assert.equal(reloaded.isMuted(), true, "the mute choice survives a reload");

  reloaded.setMuted(false);
  assert.equal(storage.getItem(audio.STORAGE_KEY), "0");
});
