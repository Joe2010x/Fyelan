const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { resolveLanguage, translate, applyLanguage } = require("../scripts/i18n.js");

test("an explicitly saved language takes precedence over browser preferences", () => {
  assert.equal(resolveLanguage("sv", ["zh-CN", "en-US"]), "sv");
});

test("browser locale variants map to the supported language set", () => {
  assert.equal(resolveLanguage(null, ["sv-SE", "en-US"]), "sv");
  assert.equal(resolveLanguage(null, ["nb-NO", "en-US"]), "no");
  assert.equal(resolveLanguage(null, ["no-NO", "en-US"]), "no");
  assert.equal(resolveLanguage(null, ["zh-CN", "en-US"]), "zh-CN");
  assert.equal(resolveLanguage(null, ["zh-TW", "en-US"]), "zh-CN");
});

test("unsupported or missing preferences fall back to English", () => {
  assert.equal(resolveLanguage(null, ["fr-FR", "de-DE"]), "en");
  assert.equal(resolveLanguage("fr", ["de-DE"]), "en");
  assert.equal(resolveLanguage(null, []), "en");
});

test("translation lookup returns localized strings and falls back to English for missing keys", () => {
  assert.equal(translate("sv", "nav.about"), "Om oss");
  assert.equal(translate("no", "nav.about"), "Om oss");
  assert.equal(translate("zh-CN", "nav.about"), "关于我们");
  assert.equal(translate("sv", "missing.key"), "missing.key");
});

test("home labels avoid the word company and game concept copy is localized", () => {
  assert.equal(translate("en", "nav.home"), "Home");
  assert.equal(translate("zh-CN", "nav.home"), "首页");
  assert.notEqual(translate("sv", "home.game.title"), "PromptPlay — Custom AI Party Game Arena");
  assert.notEqual(translate("no", "resume.job.backend.description"), "Backend development on a large event-management platform (C#, .NET, ASP.NET, Entity Framework, SQL Server).");
  assert.notEqual(translate("zh-CN", "resume.job.system.description"), "Full-stack development for a product platform across payments, logistics and analytics.");
  for (const page of ["index.html", "aijo/index.html", "joe/index.html", "privacy/index.html", "play/index.html", "dino/index.html", "gomoku/index.html", "r/index.html", "account/index.html", "account/studio/index.html", "g/index.html", "admin/index.html"]) {
    const html = fs.readFileSync(path.join(__dirname, "..", page), "utf8");
    assert.doesNotMatch(html, /Company Home|公司首页/);
  }
});

test("applying a language updates page text, metadata, document language, and active state", () => {
  const nav = { dataset: { i18n: "nav.about" }, setAttribute(name, value) { this[name] = value; } };
  const languageButton = { dataset: { language: "zh-CN" }, setAttribute(name, value) { this[name] = value; } };
  const descriptionKey = { content: "home.description" };
  const description = { content: "English description" };
  const titleKey = { content: "home.title" };
  const documentObject = {
    title: "English title",
    documentElement: {},
    querySelector(selector) {
      return {
        'meta[name="fyelan-title"]': titleKey,
        'meta[name="fyelan-description"]': descriptionKey,
        'meta[name="description"]': description
      }[selector] || null;
    },
    querySelectorAll(selector) {
      if (selector === "[data-i18n]") return [nav];
      if (selector === "[data-i18n-attr]") return [];
      if (selector === "[data-language]") return [languageButton];
      return [];
    }
  };

  applyLanguage("zh-CN", documentObject);

  assert.equal(documentObject.documentElement.lang, "zh-CN");
  assert.equal(nav.textContent, "关于我们");
  assert.equal(documentObject.title, translate("zh-CN", "home.title"));
  assert.equal(description.content, translate("zh-CN", "home.description"));
  assert.equal(languageButton["aria-pressed"], "true");
});

test("all site pages expose the same four-language selector and load the shared language module", () => {
  for (const page of ["index.html", "aijo/index.html", "joe/index.html", "privacy/index.html", "play/index.html", "dino/index.html", "gomoku/index.html", "r/index.html", "account/index.html", "account/studio/index.html", "g/index.html", "admin/index.html"]) {
    const html = fs.readFileSync(path.join(__dirname, "..", page), "utf8");
    for (const language of ["en", "sv", "no", "zh-CN"]) {
      assert.match(html, new RegExp(`data-language="${language}"`), `${page} should offer ${language}`);
    }
    assert.match(html, /scripts\/i18n\.js/, `${page} should load the shared language module`);
  }
});

test("every translation key used by a page exists in Swedish, Norwegian, and Chinese", () => {
  const { messages } = require("../scripts/i18n.js");
  for (const page of ["index.html", "aijo/index.html", "joe/index.html", "privacy/index.html", "play/index.html", "dino/index.html", "gomoku/index.html", "r/index.html", "account/index.html", "account/studio/index.html", "g/index.html", "admin/index.html"]) {
    const html = fs.readFileSync(path.join(__dirname, "..", page), "utf8");
    const keys = [...html.matchAll(/data-i18n="([^"]+)"/g)].map((match) => match[1]);
    for (const key of new Set(keys)) {
      for (const language of ["sv", "no", "zh-CN"]) {
        assert.ok(messages[language][key], `${page} key ${key} is missing ${language}`);
      }
    }
  }
});

test("each language pack contains every English translation key", () => {
  const { messages } = require("../scripts/i18n.js");
  const englishKeys = Object.keys(messages.en);
  for (const language of ["sv", "no", "zh-CN"]) {
    const missing = englishKeys.filter((key) => !Object.hasOwn(messages[language], key));
    assert.deepEqual(missing, [], `${language} is missing translations: ${missing.join(", ")}`);
  }
});

test("the gomoku room copy covers four seats and host settings in every language", () => {
  const { messages } = require("../scripts/i18n.js");
  const keys = [
    "room.gomokuYouAreRed",
    "room.gomokuYouAreBlue",
    "room.gomokuWaiting",
    "room.gomokuShape",
    "room.gomokuWinLength",
    "room.gomokuApply",
    "room.gomokuRematch",
  ];
  for (const key of keys) {
    assert.ok(messages.en[key], `en is missing ${key}`);
    for (const language of ["sv", "no", "zh-CN"]) {
      assert.ok(messages[language][key], `${language} is missing ${key}`);
      assert.notEqual(
        messages[language][key],
        messages.en[key],
        `${language} ${key} is still the English sentence`,
      );
    }
  }
  assert.match(messages.en["room.gomokuYouAreRed"], /red/i);
  assert.match(messages.en["room.gomokuYouAreBlue"], /blue/i);
});

test("the current brand name is used in page titles and no string still says Forever Young", () => {
  const { messages } = require("../scripts/i18n.js");
  for (const language of ["en", "sv", "no", "zh-CN"]) {
    for (const [key, value] of Object.entries(messages[language])) {
      assert.doesNotMatch(value, /Forever Young/, `${language} ${key} still mentions the old brand`);
    }
  }
  for (const key of ["home.title", "aijo.title", "privacy.title", "play.title", "dino.title", "gomoku.title", "room.title", "account.page.title", "studio.pageTitle", "resume.title"]) {
    for (const language of ["en", "sv", "no", "zh-CN"]) {
      assert.match(messages[language][key], /FYElan|Aijo Studio/, `${language} ${key} should name the current brand`);
    }
  }
});

