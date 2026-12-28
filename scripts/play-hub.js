/**
 * The `/play` hub: render the game cards from the client catalogue (`scripts/games/catalog.js`).
 *
 * Pure presentation — it reads `window.FyelanGames.listGames()` and builds a card per game, so
 * adding a game never means editing this page. Labels come from the shared i18n module and carry
 * `data-i18n`, so a language switch after the cards exist still retranslates them.
 *
 * (Named `play-hub.js` so it never collides with `scripts/play.js`, the terminal Mastermind CLI.)
 */
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const catalog = window.FyelanGames;
  const i18n = window.FyelanI18n;
  const grid = document.getElementById("play-grid");
  if (!catalog || !grid) return;

  const icons = { mastermind: "🔐", dino: "🦖", gomoku: "⚫", "2048": "🔢", snake: "🐍", connect4: "🔴", battleship: "🚢" };
  const t = (key) => (i18n ? i18n.translate(document.documentElement.lang, key) : key);

  function labelled(tag, kind, key) {
    const node = document.createElement(tag);
    if (kind) node.className = kind;
    node.dataset.i18n = key;
    node.textContent = t(key);
    return node;
  }

  function card(game) {
    const article = document.createElement("article");
    article.className = "card venture-card game-card";

    const top = document.createElement("div");
    top.className = "venture-top";
    const icon = document.createElement("div");
    icon.className = "venture-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = icons[game.id] || "🎮";
    const tag = labelled(
      "span",
      game.host === "browser" ? "status-pill status-emerald" : "status-pill status-indigo",
      game.i18n.tag,
    );
    top.append(icon, tag);

    const title = labelled("h3", "", game.i18n.title);
    const lead = labelled("p", "", game.i18n.lead);

    const link = document.createElement("a");
    link.className = game.host === "browser" ? "btn btn-accent" : "btn btn-primary";
    // A room game creates the room on `/r`; carry which game so the page can title the room and
    // post `{ gameId }` instead of silently falling back to the runtime's default game.
    link.href = game.host === "room" ? `${game.href}?game=${encodeURIComponent(game.id)}` : game.href;
    link.dataset.i18n = game.i18n.cta;
    link.textContent = t(game.i18n.cta);

    article.append(top, title, lead, link);
    return article;
  }

  grid.replaceChildren(...catalog.listGames().map(card));

  // ── Community games (Unit A) ────────────────────────────────────────────────────────────────────
  // Public listings rendered from /api/games. A failure leaves the section hidden; an empty answer
  // shows one line, so the feature is discoverable before the first publish.
  const community = document.getElementById("community");
  const communityGrid = document.getElementById("community-grid");
  const communityEmpty = document.getElementById("community-empty");

  function communityCard(game) {
    const article = document.createElement("article");
    article.className = "card venture-card game-card";

    const top = document.createElement("div");
    top.className = "venture-top";
    const icon = document.createElement("div");
    icon.className = "venture-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = window.FyelanGameIcons ? window.FyelanGameIcons.glyph(game.icon) : "🎮";
    top.append(icon, labelled("span", "status-pill status-emerald", "g.pill"));

    const title = document.createElement("h3");
    title.textContent = game.title || "";
    const author = document.createElement("p");
    author.className = "game-author";
    author.textContent = t("g.author").replace("{name}", (game.author && game.author.name) || t("g.anonymous"));
    const lead = document.createElement("p");
    lead.textContent = game.summary || "";

    const link = document.createElement("a");
    link.className = "btn btn-accent";
    link.href = `/g/${game.slug}`;
    link.dataset.i18n = "g.play";
    link.textContent = t("g.play");

    article.append(top, title, author, lead, link);
    return article;
  }

  async function loadCommunity() {
    if (!community || !communityGrid) return;
    try {
      const response = await fetch("/api/games?limit=6", {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      if (!response.ok) return;
      const data = await response.json().catch(() => null);
      const games = (data && data.games) || [];
      community.hidden = false;
      if (games.length === 0) {
        if (communityEmpty) communityEmpty.hidden = false;
        return;
      }
      if (communityEmpty) communityEmpty.hidden = true;
      communityGrid.replaceChildren(...games.map(communityCard));
    } catch {
      // The community list is optional: a failure leaves the section hidden.
    }
  }

  loadCommunity();
})();
