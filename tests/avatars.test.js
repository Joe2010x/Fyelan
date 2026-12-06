const test = require("node:test");
const assert = require("node:assert/strict");

const avatars = require("../scripts/avatars.js");

test("every avatar id is unique and resolvable", () => {
  const ids = avatars.list().map((avatar) => avatar.id);
  assert.ok(ids.length > 0);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.ok(avatars.has(id), `${id} should resolve`);
  assert.ok(ids.includes(avatars.DEFAULT_ID));
});

test("an unknown or missing avatar falls back to the default", () => {
  assert.equal(avatars.resolve("nope").id, avatars.DEFAULT_ID);
  assert.equal(avatars.resolve(undefined).id, avatars.DEFAULT_ID);
  assert.equal(avatars.resolve("robot").id, "robot");
});

test("the generated default is stable per seed and always a real avatar", () => {
  assert.equal(avatars.defaultFor("user-123"), avatars.defaultFor("user-123"));
  assert.ok(avatars.has(avatars.defaultFor("")));
  assert.ok(avatars.has(avatars.defaultFor("another-id")));
});

test("list returns copies so the locker cannot be mutated", () => {
  const first = avatars.list();
  first[0].emoji = "X";
  assert.notEqual(avatars.list()[0].emoji, "X");
});

test("style exposes the hue a chip needs", () => {
  assert.match(avatars.style(avatars.resolve("robot")), /^--avatar-hue:\d+$/);
});
