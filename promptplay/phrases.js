/**
 * The spark agent's *wording* for the deterministic (no-key) path, in the four languages the site
 * ships. The live provider words the same intents in the user's language (src/design-llm.js); this
 * table is the tested baseline it is measured against — so the design page is fully usable, and
 * in-language, with no model at all.
 *
 * The field labels mirror scripts/i18n.js `pp.field.*` (a test guards that they do not drift). The
 * keys of TEXT must be identical in every locale (a test guards that too), so a missing translation
 * shows up as a failing test rather than an English line in a Chinese chat.
 *
 * UMD so this is both `node --test`-able and usable in the browser (the same pattern as
 * promptplay/fields.js).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayPhrases = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const SUPPORTED = ["en", "sv", "no", "zh-CN"];

  const FIELD_LABELS = {
    en: {
      name: "Name", type: "Game type", concept: "Concept", mechanic: "Core mechanic",
      board: "Board & layout", input: "Input", rules: "Rules", winlose: "Win & lose",
      scoring: "Scoring", difficulty: "Difficulty", pacing: "Pacing & bounds",
      screens: "Screens", sound: "Sound", randomness: "Randomness", theme: "Theme",
      feasibility: "Can this be built?",
    },
    sv: {
      name: "Namn", type: "Speltyp", concept: "Koncept", mechanic: "Kärnmekanik",
      board: "Bräd & layout", input: "Ingång", rules: "Regler", winlose: "Vinst & förlust",
      scoring: "Poäng", difficulty: "Svårighetsgrad", pacing: "Tempo & gränser",
      screens: "Skärmar", sound: "Ljud", randomness: "Slumpmässighet", theme: "Tema",
      feasibility: "Går detta att bygga?",
    },
    no: {
      name: "Navn", type: "Spilletype", concept: "Konsept", mechanic: "Kjerne-mekanikk",
      board: "Brett & layout", input: "Inngang", rules: "Regler", winlose: "Vinn & tap",
      scoring: "Poeng", difficulty: "Vanskelighetsgrad", pacing: "Tempo & grenser",
      screens: "Skjermer", sound: "Lyd", randomness: "Tilfeldighet", theme: "Tema",
      feasibility: "Kan dette bygges?",
    },
    "zh-CN": {
      name: "名称", type: "游戏类型", concept: "概念", mechanic: "核心玩法",
      board: "棋盘与布局", input: "操作", rules: "规则", winlose: "胜负",
      scoring: "计分", difficulty: "难度", pacing: "节奏与边界",
      screens: "画面", sound: "音效", randomness: "随机性", theme: "主题",
      feasibility: "能不能做出来？",
    },
  };

  /** Normalise a language tag to a supported locale (an unknown tag falls back to English). */
  function locale(language) {
    const tag = String(language || "").trim();
    if (SUPPORTED.includes(tag)) return tag;
    if (/^zh/i.test(tag)) return "zh-CN";
    if (/^sv/i.test(tag)) return "sv";
    if (/^no|^nb|^nn/i.test(tag)) return "no";
    return "en";
  }

  /** The label for a checklist field in a language (the key itself if it is unknown). */
  function fieldLabel(language, key) {
    return FIELD_LABELS[locale(language)][key] || FIELD_LABELS.en[key] || key;
  }

  /** The human name of a language, for the model prompt ("Reply in Simplified Chinese"). */
  function languageName(language) {
    return {
      en: "English",
      sv: "Swedish",
      no: "Norwegian",
      "zh-CN": "Simplified Chinese",
    }[locale(language)];
  }

  /**
   * The chat lines the deterministic path can say. Every locale carries the same keys (a test
   * guards it); `{field}` is filled from FIELD_LABELS by `text`, so a label never has to be
   * concatenated in English by the caller.
   */
  const TEXT = {
    en: {
      greet: "Welcome — I'm Spark. Let's design a game together. What would you like to make?",
      nudge: "Let's work on {field}.",
      reframe: "I keep this a simple, family-friendly game — let's work on {field} instead.",
      reframeNext: "I keep this a simple, family-friendly game — let's work on the next part instead.",
      confirmOffer: "Everything checks out — shall I confirm?",
      reviewNeeded: "{count} of the key decisions are still my suggestion, not yours — confirm them (or edit them) and we're ready.",
      accepted: "Confirmed — those are your decisions now.",
      conclude: "We've gone a few rounds without progress — want to save a draft and finish? You can come back anytime.",
      notReady: "Not quite — {count} thing(s) still need work.",
      confirmed: "Done — the design is ready to generate.",
      concluded: "Draft saved. Come back whenever you like to keep going.",
      noIdea: "I didn't catch a new detail there. Tell me one thing you enjoy — a goal, a rule, or a game you like.",
      found: "Yes — {name}: {summary} I filled in {filled} parts for you; tweak anything in the checklist.",
      ack: "Got it — {field} noted.",
      default: "I picked a default for {field}.",
      unchanged: "I didn't catch a new detail. Tell me a rule or a goal, or click a checklist item to edit it.",
      bugReport: "Got it — what's wrong: the controls, the rules, or the goal? You can also click a checklist item to edit it.",
      knowGame: "Yes — {name}: {summary}",
      gameHowTo: "In {name}: {howToPlay}",
      askDesign: "Would you like me to design a {name} game? I'll fill the checklist and you can tweak it.",
      knownGames: "I know these classic games: {games}. Which one would you like to make?",
      assumeParty: "Played by a small group at a casual gathering, in short rounds",
      refined: "Adjusted the look — {change}.",
    },
    sv: {
      greet: "Välkommen — jag är Spark. Låt oss designa ett spel tillsammans. Vad vill du göra?",
      nudge: "Nu tar vi {field}.",
      reframe: "Jag håller det här till ett enkelt, familjevänligt spel — vi tar {field} i stället.",
      reframeNext: "Jag håller det här till ett enkelt, familjevänligt spel — vi tar nästa del i stället.",
      confirmOffer: "Allt stämmer — ska jag bekräfta?",
      reviewNeeded: "{count} av de viktiga besluten är fortfarande mitt förslag, inte ditt — bekräfta dem (eller ändra dem) så är vi klara.",
      accepted: "Bekräftat — nu är de dina beslut.",
      conclude: "Vi har gått några varv utan framsteg — vill du spara ett utkast och avsluta? Du kan komma tillbaka när som helst.",
      notReady: "Inte riktigt — {count} sak(er) behöver mer.",
      confirmed: "Klart — designen är redo att skapas.",
      concluded: "Utkast sparat. Kom tillbaka när du vill fortsätta.",
      noIdea: "Jag fick ingen ny detalj. Berätta en sak du gillar — ett mål, en regel eller ett spel.",
      found: "Ja — {name}: {summary} Jag fyllde i {filled} delar; ändra vad du vill i listan.",
      ack: "Uppfattat — {field} antecknat.",
      default: "Jag valde en standard för {field}.",
      unchanged: "Jag hittade inget nytt där. Berätta en regel eller ett mål, eller klicka på en rad i listan för att ändra.",
      bugReport: "Uppfattat — vad är fel: styrningen, reglerna eller målet? Du kan också klicka på en rad i listan för att ändra.",
      knowGame: "Ja — {name}: {summary}",
      gameHowTo: "I {name}: {howToPlay}",
      askDesign: "Vill du att jag designar ett {name}-spel? Jag fyller i listan och du kan ändra.",
      knownGames: "Jag kan de här klassiska spelen: {games}. Vilket vill du göra?",
      assumeParty: "Spelas av en liten grupp vid ett informellt tillfälle, i korta rundor",
      refined: "Jag justerade utseendet — {change}.",
    },
    no: {
      greet: "Velkommen — jeg er Spark. La oss designe et spill sammen. Hva vil du lage?",
      nudge: "La oss ta {field}.",
      reframe: "Jeg holder dette til et enkelt, familievennlig spill — la oss ta {field} i stedet.",
      reframeNext: "Jeg holder dette til et enkelt, familievennlig spill — la oss ta neste del i stedet.",
      confirmOffer: "Alt stemmer — skal jeg bekrefte?",
      reviewNeeded: "{count} av de viktige beslutningene er fortsatt mitt forslag, ikke ditt — bekreft dem (eller endre dem), så er vi klare.",
      accepted: "Bekreftet — nå er de dine beslutninger.",
      conclude: "Vi har gått noen runder uten fremgang — vil du lagre et utkast og avslutte? Du kan komme tilbake når som helst.",
      notReady: "Ikke helt — {count} ting trenger mer.",
      confirmed: "Ferdig — designen er klar til å lages.",
      concluded: "Utkast lagret. Kom tilbake når du vil fortsette.",
      noIdea: "Jeg fikk ingen ny detalj. Fortell én ting du liker — et mål, en regel eller et spill.",
      found: "Ja — {name}: {summary} Jeg fylte inn {filled} deler; endre det du vil i listen.",
      ack: "Oppfattet — {field} notert.",
      default: "Jeg valgte en standard for {field}.",
      unchanged: "Jeg fant ikke noe nytt der. Fortell en regel eller et mål, eller klikk på en rad i listen for å endre.",
      bugReport: "Oppfattet — hva er galt: styringen, reglene eller målet? Du kan også klikke på en rad i listen for å endre.",
      knowGame: "Ja — {name}: {summary}",
      gameHowTo: "I {name}: {howToPlay}",
      askDesign: "Vil du at jeg designer et {name}-spill? Jeg fyller ut listen og du kan endre.",
      knownGames: "Jeg kan disse klassiske spillene: {games}. Hvilket vil du lage?",
      assumeParty: "Spilles av en liten gruppe i en uformell setting, i korte runder",
      refined: "Jeg justerte utseendet — {change}.",
    },
    "zh-CN": {
      greet: "欢迎，我是 Spark。我们一起设计一个游戏吧，你想做什么？",
      nudge: "我们来定一下{field}吧。",
      reframe: "我想保持简单、适合全家的游戏——我们先来定{field}吧。",
      reframeNext: "我想保持简单、适合全家的游戏——我们先来定下一项吧。",
      confirmOffer: "都齐了，要我确认吗？",
      reviewNeeded: "有 {count} 项关键设计还是我的建议、不是你定的——确认一下（或直接改）就可以开始了。",
      accepted: "确认好了——这些现在都是你的决定。",
      conclude: "我们几轮都没有进展——要不要先存个草稿结束？你随时可以回来继续。",
      notReady: "还差一点——有 {count} 项还需要补。",
      confirmed: "完成——设计可以生成了。",
      concluded: "草稿已保存。想继续时随时回来。",
      noIdea: "我没抓到新的信息。说一个你喜欢的点——一个目标、一条规则，或者一个你喜欢的游戏。",
      found: "知道——{name}：{summary} 我先帮你填了 {filled} 项，清单里可以随时改。",
      ack: "记下了——{field}。",
      default: "我为{field}选了一个默认值。",
      unchanged: "这条里我没发现新信息。你可以说一条规则或目标，也可以直接点清单里的某一项改。",
      bugReport: "明白了——是操作、规则还是目标有问题？你也可以直接点清单里的某一项改。",
      knowGame: "知道——{name}：{summary}",
      gameHowTo: "{name}的玩法：{howToPlay}",
      askDesign: "要做一个{name}游戏吗？我先帮你把清单填好，你可以慢慢改。",
      knownGames: "我知道这些经典游戏：{games}。你想做哪一个？",
      assumeParty: "聚会场合，几个人一起玩，一局时间不长",
      refined: "外观调好了——{change}。",
    },
  };

  /** Fill `{name}` placeholders; `{field}` resolves through FIELD_LABELS in the same language. */
  function fill(template, params, language) {
    const values = Object.assign({}, params);
    if (values.fieldKey) values.field = fieldLabel(language, values.fieldKey);
    return String(template).replace(/\{(\w+)\}/g, (match, key) =>
      values[key] == null ? match : String(values[key]),
    );
  }

  /**
   * A chat line in a language: `text("zh-CN", "nudge", { fieldKey: "name" })` → "我们来定一下名称吧。"
   * An unknown key falls back to English (never to a raw key in the chat).
   */
  function text(language, key, params) {
    const table = TEXT[locale(language)];
    const template = (table && table[key]) || TEXT.en[key] || key;
    return fill(template, params || {}, language);
  }

  /**
   * The language a message is written in, falling back to the page language: a Han character means
   * Simplified Chinese; everything else keeps the page's locale (a heuristic, deliberately small —
   * the model gets the same hint and is asked to follow the user's language anyway).
   */
  function detect(text, fallback) {
    const value = String(text || "");
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(value)) return "zh-CN";
    return locale(fallback);
  }

  return { SUPPORTED, FIELD_LABELS, TEXT, locale, fieldLabel, languageName, text, detect };
});
