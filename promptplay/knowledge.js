/**
 * The classic-games knowledge the deterministic path uses when no model is available.
 *
 * This is deliberately a small, curated, *tested* table rather than a live web search: it answers
 * "do you know Klotski / 俄罗斯方块?" honestly, seeds the spec from a real preset, and gives the live
 * provider a baseline to be measured against (the same stub-provider discipline as promptplay/llm.js).
 * Adding a game is one entry here — no code change, no key, no network.
 *
 * Content is provided in English and Simplified Chinese (the two languages the design conversations
 * use most); other locales fall back to English content while their chat phrasing is localised by
 * promptplay/phrases.js. A preset writes only legal spec paths (promptplay/schema.js writes) and is
 * meant to be editable in the checklist afterwards — never a claim of a finished game.
 *
 * UMD so this is both `node --test`-able and usable in the browser.
 */
(function (root, factory) {
  const api = factory(
    typeof module !== "undefined" ? require("./phrases.js") : root.FyelanPromptPlayPhrases,
  );
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayKnowledge = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (phrases) {
  const GAMES = [
    {
      kind: "falling-blocks",
      aliases: ["tetris", "falling blocks", "falling-blocks", "block puzzle", "俄罗斯方块", "方块消行"],
      name: { en: "Falling Blocks", sv: "Falling Blocks", no: "Falling Blocks", "zh-CN": "俄罗斯方块" },
      summary: {
        en: "Blocks fall from the top — move and rotate them to fill complete rows and clear them.",
        "zh-CN": "方块从上方落下，移动和旋转它们，把整行填满就能消行。",
      },
      content: {
        en: {
          mechanic: "Move and rotate falling blocks; a full row clears.",
          howToPlay: "Press left/right to move, up to rotate, down to drop faster. The stack reaching the top ends the run.",
          win: "Clear the target number of rows (say 10), or score highest before time runs out.",
          lose: "The stack reaches the top, or the clock runs out.",
          scoring: "Each cleared row scores; clearing several rows at once scores more.",
        },
        "zh-CN": {
          mechanic: "移动和旋转下落的方块，填满一整行就会消除。",
          howToPlay: "← → 移动，↑ 旋转，↓ 加速。方块堆到顶部就结束。",
          win: "消掉目标行数（比如 10 行），或在时间内拿到最高分。",
          lose: "方块堆到顶部，或时间用完。",
          scoring: "每消一行得分，一次消多行得分更多。",
        },
      },
      board: { layout: "grid", size: 10 },
      input: "keyboard",
      matchSeconds: 600,
      scoringModel: "score",
    },
    {
      kind: "sliding-blocks",
      aliases: ["klotski", "sliding blocks", "sliding-blocks", "华容道", "滑块", "移动方块"],
      name: { en: "Sliding Blocks", sv: "Sliding Blocks", no: "Sliding Blocks", "zh-CN": "华容道" },
      summary: {
        en: "Slide blocks on a 4×5 board to move the 2×2 block to the exit.",
        "zh-CN": "在 4×5 的棋盘上滑动方块，把 2×2 的大块移到出口。",
      },
      content: {
        en: {
          mechanic: "Slide one block at a time into an adjacent empty space — no rotation, no jumping.",
          howToPlay: "Click a block next to the empty space to slide it; get the big block to the exit at the bottom.",
          win: "The 2×2 block reaches the exit in the bottom middle.",
          lose: "The step limit is reached before the puzzle is solved.",
          scoring: "Fewer moves score higher.",
        },
        "zh-CN": {
          mechanic: "一次只能把一个方块滑进相邻的空格，不能旋转、不能跳过别的方块。",
          howToPlay: "点击空格旁边的方块把它滑过去，直到大块到达底部出口。",
          win: "2×2 大块到达底部中间的出口。",
          lose: "步数用完还没解开。",
          scoring: "步数越少分数越高。",
        },
      },
      board: { layout: "grid", size: 20 },
      input: "click",
      matchSeconds: 900,
      scoringModel: "score",
    },
    {
      kind: "grid-deduction",
      aliases: ["sudoku", "数独", "九宫格"],
      name: { en: "Sudoku", sv: "Sudoku", no: "Sudoku", "zh-CN": "数独" },
      summary: {
        en: "Fill a 9×9 grid so every row, column and box holds 1–9 once.",
        "zh-CN": "在 9×9 的网格里填数字，让每行、每列、每个 3×3 宫都含 1–9 各一次。",
      },
      content: {
        en: {
          mechanic: "Place a digit in an empty cell.",
          howToPlay: "Fill every empty cell with 1–9, one per row, column and 3×3 box.",
          win: "The whole grid is filled and every row, column and box is valid.",
          lose: "A placement breaks a row, column or box.",
          scoring: "Fewer wrong placements, and faster solves, score higher.",
        },
        "zh-CN": {
          mechanic: "在空格里填一个数字。",
          howToPlay: "把每个空格填上 1–9，每行、每列、每个 3×3 宫不能重复。",
          win: "整个网格填满且全部合法。",
          lose: "某个数字让一行、一列或一个宫重复。",
          scoring: "填错越少、解得越快，分数越高。",
        },
      },
      board: { layout: "grid", size: 9 },
      input: "click",
      matchSeconds: 900,
      scoringModel: "score",
    },
    {
      kind: "snake",
      aliases: ["snake", "贪吃蛇", "贪食蛇"],
      name: { en: "Snake", sv: "Snake", no: "Snake", "zh-CN": "贪吃蛇" },
      summary: {
        en: "Steer a growing snake to eat food without hitting a wall or yourself.",
        "zh-CN": "操控一条不断变长的蛇吃食物，不能撞墙或撞到自己。",
      },
      content: {
        en: {
          mechanic: "Each food makes the snake longer; one wrong turn ends the run.",
          howToPlay: "Use the arrow keys to steer. Eat food to grow; avoid the walls and your own tail.",
          win: "Eat 10 foods before the clock runs out.",
          lose: "The snake hits a wall or its own tail.",
          scoring: "Each food scores 10; the run ends on a crash.",
        },
        "zh-CN": {
          mechanic: "每吃一个食物蛇就变长，转错一次就结束。",
          howToPlay: "用方向键控制，吃到食物变长，别撞墙和尾巴。",
          win: "在时间内吃到 10 个食物。",
          lose: "撞墙或撞到自己的尾巴。",
          scoring: "每个食物 10 分，撞到就结束。",
        },
      },
      board: { layout: "grid", size: 20 },
      input: "keyboard",
      matchSeconds: 300,
      scoringModel: "score",
    },
    {
      kind: "merge-tiles",
      aliases: ["2048", "merge tiles", "merge-tiles", "合并数字"],
      name: { en: "Merge Tiles", sv: "Merge Tiles", no: "Merge Tiles", "zh-CN": "2048" },
      summary: {
        en: "Slide numbered tiles; equal neighbours merge and double.",
        "zh-CN": "滑动数字方块，相同的数字会合并并翻倍。",
      },
      content: {
        en: {
          mechanic: "Every swipe moves all tiles; equal neighbours merge into one.",
          howToPlay: "Swipe or use the arrow keys. Equal tiles merge; a full board with no merges ends the run.",
          win: "Create a 2048 tile.",
          lose: "The board is full and nothing can merge.",
          scoring: "Higher tiles score more; the total of merges is the score.",
        },
        "zh-CN": {
          mechanic: "每次滑动所有方块一起移动，相同数字合并成一个。",
          howToPlay: "用方向键滑动，相同数字合并；棋盘满了又没法合并就结束。",
          win: "合成 2048。",
          lose: "棋盘填满且无法再合并。",
          scoring: "数字越大分越高，合并的总和就是分数。",
        },
      },
      board: { layout: "grid", size: 4 },
      input: "keyboard",
      matchSeconds: 600,
      scoringModel: "score",
    },
    {
      kind: "minesweeper",
      aliases: ["minesweeper", "扫雷", "挖雷"],
      name: { en: "Minesweeper", sv: "Minesweeper", no: "Minesweeper", "zh-CN": "扫雷" },
      summary: {
        en: "Reveal every safe square without opening a mine.",
        "zh-CN": "翻开所有安全格，同时不要点开地雷。",
      },
      content: {
        en: {
          mechanic: "A number says how many mines touch that square; flag the rest.",
          howToPlay: "Click a square to open it. Numbers count adjacent mines; right-click to flag a suspected mine.",
          win: "Every safe square is open.",
          lose: "A mine is opened.",
          scoring: "Faster clears score higher.",
        },
        "zh-CN": {
          mechanic: "数字表示周围八格里有几颗雷，把其余的插旗。",
          howToPlay: "点击格子翻开，数字是周围的地雷数，右键插旗标记。",
          win: "所有安全格都翻开。",
          lose: "点开了一颗地雷。",
          scoring: "解得越快分数越高。",
        },
      },
      board: { layout: "grid", size: 9 },
      input: "click",
      matchSeconds: 900,
      scoringModel: "score",
    },
    {
      kind: "breakout",
      aliases: ["breakout", "brick breaker", "打砖块", "砖块"],
      name: { en: "Brick Breaker", sv: "Brick Breaker", no: "Brick Breaker", "zh-CN": "打砖块" },
      summary: {
        en: "Bounce a ball with a paddle to clear every brick.",
        "zh-CN": "用挡板把球弹回去，打掉所有砖块。",
      },
      content: {
        en: {
          mechanic: "The ball bounces off the paddle and walls; bricks disappear on contact.",
          howToPlay: "Move the paddle left/right to keep the ball in play and clear the bricks.",
          win: "Every brick is cleared.",
          lose: "The ball falls past the paddle, or the clock runs out.",
          scoring: "Each brick scores; clearing faster scores more.",
        },
        "zh-CN": {
          mechanic: "球碰到挡板和墙会反弹，撞到砖块就把它打掉。",
          howToPlay: "左右移动挡板接住球，把砖块全部打掉。",
          win: "所有砖块都被打掉。",
          lose: "球掉到挡板下面，或时间用完。",
          scoring: "每块砖都有分，越快清完分越高。",
        },
      },
      board: { layout: "canvas", size: 480 },
      input: "keyboard",
      matchSeconds: 300,
      scoringModel: "score",
    },
  ];

  /** The checklist items a preset decides (feasibility and type settle on their own). */
  const PRESET_FIELDS = [
    "name", "concept", "mechanic", "board", "input", "rules", "winlose",
    "scoring", "difficulty", "pacing", "screens", "sound", "randomness", "theme",
  ];

  /** Escape a literal for a RegExp (an alias is data, never a pattern). */
  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /**
   * The game a message is about, or null. A Latin alias matches on a word boundary (so "snake"
   * does not match "snakeskin"), a CJK alias matches as a substring (Chinese has no word spaces).
   */
  function match(text) {
    const lower = String(text || "").toLowerCase();
    if (!lower.trim()) return null;
    for (const game of GAMES) {
      for (const alias of game.aliases) {
        const needle = alias.toLowerCase();
        const isLatin = /^[\x20-\x7e]+$/.test(needle);
        if (isLatin ? new RegExp(`\\b${escapeRegExp(needle)}\\b`).test(lower) : lower.includes(needle)) {
          return game;
        }
      }
    }
    return null;
  }

  function byKind(kind) {
    return GAMES.find((game) => game.kind === kind) || null;
  }

  function contentFor(game, language) {
    return game.content[phrases.locale(language)] || game.content.en;
  }

  function name(game, language) {
    return game.name[phrases.locale(language)] || game.name.en;
  }

  function summary(game, language) {
    return game.summary[phrases.locale(language)] || game.summary.en;
  }

  function howToPlay(game, language) {
    return contentFor(game, language).howToPlay;
  }

  /** The known game names in a language, joined for a chat line ("俄罗斯方块、华容道、…"). */
  function gamesText(language) {
    const separator = phrases.locale(language) === "zh-CN" ? "、" : ", ";
    return GAMES.map((game) => name(game, language)).join(separator);
  }

  /**
   * Does the message ask for a game to be *made*, not merely ask about one? This is the difference
   * between "do you know Klotski?" (answer, then ask) and "make me a Klotski game" (fill the preset).
   *
   * The commitment phrases matter as much as the imperatives: after spark proposes a direction, a
   * natural way to say yes is "那就按你说的做俄罗斯方块吧" — which contains no "I want to make" but
   * is unmistakably a decision. Without them the D29 gate treated a clearly-committed user as a
   * question and wrote nothing, so the design never advanced (found in a live turn).
   */
  const INTENT = /(想做|做一个|做一|我要做|我要一|要做一个|想要|设计|来一个|来一|帮我做|做成|就做|做这个|就这个|开始做|开做|开工|开始吧|按你说的|照你说的|听你的|照这个做|按这个来|make|build|create|design|i want|i'd like|let'?s make|let'?s build|go with that|sounds good,? let'?s)/i;
  /** A knowledge question: answered directly, never turned into field values. */
  const QUESTION = /[?？]|吗|你知道|知道|认识|听说过|是什么|怎么玩|什么游戏|哪些游戏|哪些|哪个游戏|你会什么|你能做什么|有什么游戏|what games|which games|what can you do|what do you know|what is|what'?s|do you know|have you heard/i;
  /** A yes to a pending "shall I design it?" — CJK has no word boundary, so the two are separate. */
  const AFFIRM_CJK = /^(要|好|好的|嗯|对|可以|行|做|来吧|做吧|是)/;
  const AFFIRM_LATIN = /^(yes|yeah|yep|sure|ok|okay|please|do it|let'?s do it)\b/i;
  /** "Let's start" in the middle of a sentence ("基本正确那开始吧") still means yes. */
  const AFFIRM_ANY = /(开始|开做|就做|做这个|这个吧|那就|go ahead|go for it|start|let'?s go)/i;
  /** A bug report / "it doesn't work" — answered with a guiding question, never stored as a value. */
  const BUG = /(bug|broken|doesn'?t work|not working|有.{0,4}(bug|问题)|不对|没反应|玩不了|出错|错了|卡住)/i;

  function designIntent(text) {
    return INTENT.test(String(text || ""));
  }

  function isQuestion(text) {
    return QUESTION.test(String(text || ""));
  }

  function isAffirmative(text) {
    const value = String(text || "").trim();
    return AFFIRM_CJK.test(value) || AFFIRM_LATIN.test(value) || AFFIRM_ANY.test(value);
  }

  function isBugReport(text) {
    return BUG.test(String(text || ""));
  }

  /**
   * The spec updates for a game, in the user's language (English content otherwise). Only legal
   * write paths (promptplay/schema.js) are used, so the checklist — not this table — decides the
   * status of every field. `fields` is what the reply reports as filled.
   */
  function preset(game, language) {
    const content = contentFor(game, language);
    return {
      updates: {
        "meta.name": name(game, language),
        "meta.summary": summary(game, language),
        "rules.mechanic": content.mechanic,
        "rules.mechanicKind": game.kind,
        "game.board": { layout: game.board.layout, size: game.board.size },
        "game.input": game.input,
        "rules.howToPlay": content.howToPlay,
        "rules.win": content.win,
        "rules.lose": content.lose,
        "rules.scoring": { model: game.scoringModel, rules: content.scoring },
        "game.config.difficulty": ["easy", "medium", "hard"],
        "limits.matchSeconds": game.matchSeconds,
        "presentation.intro": { screen: "default", sound: "default" },
        "presentation.outro": { screen: "default", sound: "default" },
        "presentation.theme": "auto",
        "game.rng.seeded": true,
      },
      fields: PRESET_FIELDS.slice(),
    };
  }

  return { GAMES, PRESET_FIELDS, match, byKind, name, summary, howToPlay, gamesText, designIntent, isQuestion, isAffirmative, isBugReport, preset };
});
