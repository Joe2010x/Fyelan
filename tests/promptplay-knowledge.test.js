const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const fields = require("../promptplay/fields.js");
const loop = require("../promptplay/loop.js");
const knowledge = require("../promptplay/knowledge.js");

test("classic games are recognised by their Chinese and English names", () => {
  assert.equal(knowledge.match("你知道华容道吗？").kind, "sliding-blocks");
  assert.equal(knowledge.match("do you know klotski?").kind, "sliding-blocks");
  assert.equal(knowledge.match("我想做俄罗斯方块").kind, "falling-blocks");
  assert.equal(knowledge.match("make a tetris-like game").kind, "falling-blocks");
  assert.equal(knowledge.match("数独").kind, "grid-deduction");
  assert.equal(knowledge.match("贪吃蛇").kind, "snake");
  assert.equal(knowledge.match("扫雷").kind, "minesweeper");
  assert.equal(knowledge.match("打砖块").kind, "breakout");
  assert.equal(knowledge.match("2048").kind, "merge-tiles");
});

test("an unrelated message matches no game (no false positive)", () => {
  assert.equal(knowledge.match("snakeskin boots"), null, "a Latin alias needs a word boundary");
  assert.equal(knowledge.match("a quiet puzzle about clouds"), null);
  assert.equal(knowledge.match(""), null);
  assert.equal(knowledge.match(undefined), null);
});

test("a preset fills the checklist green in one pass", () => {
  const game = knowledge.byKind("falling-blocks");
  const { updates, fields: keys } = knowledge.preset(game, "zh-CN");
  const spec = loop.applyUpdates(schema.emptyDesign(), updates);
  const rm = fields.roadmap(spec);
  assert.equal(rm.isComplete, true, JSON.stringify(rm.fields));
  assert.equal(rm.counts.red, 0);
  assert.equal(spec.meta.name, "俄罗斯方块");
  assert.equal(spec.rules.mechanicKind, "falling-blocks");
  assert.equal(keys.length, 14, "the reply reports the checklist items a preset decides");
});

test("every preset writes only legal spec paths", () => {
  for (const game of knowledge.GAMES) {
    const { updates } = knowledge.preset(game, "en");
    for (const path of Object.keys(updates)) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(schema.WRITABLE_PATHS, path),
        `${game.kind}: ${path} is not a legal write`,
      );
    }
    const spec = loop.applyUpdates(schema.emptyDesign(), updates);
    assert.equal(fields.roadmap(spec).isComplete, true, `${game.kind} should be generatable`);
  }
});

test("a knowledge question is not a design request, and a yes is recognised", () => {
  assert.equal(knowledge.designIntent("你知道华容道吗？"), false);
  assert.equal(knowledge.isQuestion("你知道华容道吗？"), true);
  assert.equal(knowledge.designIntent("我想做一个华容道"), true);
  assert.equal(knowledge.isQuestion("我想做一个华容道"), false);
  // "Name the game" alone is a question to answer, not an order to fill a preset.
  assert.equal(knowledge.designIntent("klotski"), false);
  assert.equal(knowledge.isAffirmative("要"), true);
  assert.equal(knowledge.isAffirmative("好的"), true);
  assert.equal(knowledge.isAffirmative("yes"), true);
  assert.equal(knowledge.isAffirmative("不要"), false);
  assert.equal(knowledge.isAffirmative("hmm"), false);
});

test("a general game question is recognised, and the known games are listed in the language", () => {
  assert.equal(knowledge.isQuestion("知道什么游戏"), true);
  assert.equal(knowledge.isQuestion("你知道什么游戏？"), true);
  assert.equal(knowledge.designIntent("知道什么游戏"), false);
  assert.match(knowledge.gamesText("zh-CN"), /华容道/);
  assert.match(knowledge.gamesText("zh-CN"), /、/);
  assert.match(knowledge.gamesText("en"), /Sliding Blocks/);
});

test("a loose yes and a bug report are recognised (the transcript's failed turns)", () => {
  assert.equal(knowledge.isAffirmative("基本正确那开始吧"), true);
  assert.equal(knowledge.designIntent("就做这个华容道"), true);
  assert.equal(knowledge.isBugReport("移动有bug"), true);
  assert.equal(knowledge.isBugReport("能不能做华容道"), false);
});
