const test = require("node:test");
const assert = require("node:assert/strict");
const phrases = require("../promptplay/phrases.js");
const i18n = require("../scripts/i18n.js");

const FIELD_KEYS = [
  "name", "type", "concept", "mechanic", "board", "input", "rules", "winlose",
  "scoring", "difficulty", "pacing", "screens", "sound", "randomness", "theme", "feasibility",
];

test("every locale carries the same phrase keys", () => {
  const keys = Object.keys(phrases.TEXT.en).sort();
  for (const locale of phrases.SUPPORTED) {
    assert.deepEqual(Object.keys(phrases.TEXT[locale]).sort(), keys, locale);
  }
});

test("the field labels mirror the site's pp.field.* translations", () => {
  for (const locale of phrases.SUPPORTED) {
    for (const key of FIELD_KEYS) {
      assert.equal(
        phrases.FIELD_LABELS[locale][key],
        i18n.translate(locale, `pp.field.${key}`),
        `${locale}/${key}`,
      );
    }
  }
});

test("a phrase is worded in the requested language and fills the field label", () => {
  assert.equal(phrases.text("en", "nudge", { fieldKey: "name" }), "Let's work on Name.");
  assert.equal(phrases.text("zh-CN", "nudge", { fieldKey: "name" }), "我们来定一下名称吧。");
  assert.equal(phrases.text("sv", "nudge", { fieldKey: "name" }), "Nu tar vi Namn.");
  assert.match(phrases.text("zh-CN", "notReady", { count: 2 }), /2/);
  // An unknown key never leaks into the chat as a raw key.
  assert.equal(phrases.text("en", "nope"), "nope");
});

test("a language tag is normalised and an unknown one falls back to English", () => {
  assert.equal(phrases.locale("zh"), "zh-CN");
  assert.equal(phrases.locale("sv-SE"), "sv");
  assert.equal(phrases.locale("nb"), "no");
  assert.equal(phrases.locale("fr"), "en");
  assert.equal(phrases.languageName("zh-CN"), "Simplified Chinese");
  assert.equal(phrases.languageName("no"), "Norwegian");
});

test("the language is detected from the message, falling back to the page language", () => {
  assert.equal(phrases.detect("你知道华容道吗", "en"), "zh-CN");
  assert.equal(phrases.detect("do you know klotski", "zh-CN"), "zh-CN");
  assert.equal(phrases.detect("do you know klotski", "sv"), "sv");
  assert.equal(phrases.detect("", "no"), "no");
});
