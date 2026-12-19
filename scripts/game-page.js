/**
 * The public game page (`/g/<slug>`) and its index (`/g/`).
 *
 * A public listing is played in the same sandboxed frame as the Studio's Preview (D51), with the
 * same opaque origin and CSP (`scripts/game-frame.js`). The page never sees another author's spec:
 * the API returns the playable contract only (manifest + ui + engine source).
 *
 * The pure half — path parsing and the API URLs — is exported for `node --test`; `init` is the only
 * function that touches the DOM.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanGamePage = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  const PAGE_LIMIT = 24;

  /** `/g/` → `{ index: true, slug: null }`; `/g/my-game` → `{ index: false, slug: "my-game" }`. */
  function parsePath(pathname) {
    const parts = String(pathname || "/").split("/").filter(Boolean);
    if (parts[0] !== "g") return { index: true, slug: null };
    const slug = parts[1] || null;
    return { index: !slug, slug };
  }

  function listUrl(limit = PAGE_LIMIT) {
    return `/api/games?limit=${Math.max(1, Math.min(50, Number(limit) || PAGE_LIMIT))}`;
  }

  function listingUrl(slug) {
    return `/api/games/${encodeURIComponent(String(slug || ""))}`;
  }

  function sourceUrl(slug) {
    return `/api/games/${encodeURIComponent(String(slug || ""))}/source`;
  }

  function text(doc, tag, className, value) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function iconOf(value) {
    const icons = root && root.FyelanGameIcons;
    return icons ? icons.glyph(value) : "🎮";
  }

  function authorLine(t, game) {
    const name = game && game.author && game.author.name ? game.author.name : t("g.anonymous");
    return t("g.author").replace("{name}", name);
  }

  async function fetchJson(url) {
    try {
      const response = await fetch(url, {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      const body = await response.json().catch(() => null);
      return { ok: Boolean(response && response.ok), status: response ? response.status : 0, body };
    } catch {
      return { ok: false, status: 0, body: null };
    }
  }

  /** One community card, linking to its public page. */
  function card(doc, t, game) {
    const article = text(doc, "article", "card venture-card game-card");
    const top = text(doc, "div", "venture-top");
    const icon = text(doc, "div", "venture-icon", iconOf(game.icon));
    icon.setAttribute("aria-hidden", "true");
    top.append(icon, text(doc, "span", "status-pill status-emerald", t("g.pill")));

    const link = text(doc, "a", "btn btn-accent", t("g.play"));
    link.href = `/g/${game.slug}`;

    article.append(
      top,
      text(doc, "h3", "", game.title),
      text(doc, "p", "game-author", authorLine(t, game)),
      text(doc, "p", "", game.summary || ""),
      link,
    );
    return article;
  }

  async function renderIndex(doc, t, holder, setStatus) {
    setStatus("g.loading");
    const result = await fetchJson(listUrl());
    if (!result.ok) {
      setStatus("g.error");
      return;
    }
    const games = (result.body && result.body.games) || [];
    if (games.length === 0) {
      setStatus("");
      holder.replaceChildren(text(doc, "p", "profile-empty", t("g.empty")));
      return;
    }
    setStatus("");
    const grid = text(doc, "div", "cards-3");
    grid.append(...games.map((game) => card(doc, t, game)));
    holder.replaceChildren(grid);
  }

  async function renderGame(doc, win, t, holder, setStatus, slug) {
    const frameModule = (win && win.FyelanGameFrame) || (root && root.FyelanGameFrame) || null;
    setStatus("g.loading");
    const [listing, source] = await Promise.all([fetchJson(listingUrl(slug)), fetchJson(sourceUrl(slug))]);
    if (!listing.ok) {
      setStatus("");
      renderNotFound(doc, t, holder);
      return;
    }
    const game = (listing.body && listing.body.game) || {};

    const indexHead = doc.getElementById("game-index-head");
    const detailHead = doc.getElementById("game-detail-head");
    if (indexHead) indexHead.hidden = true;
    if (detailHead) detailHead.hidden = false;
    const titleEl = doc.getElementById("game-detail-title");
    if (titleEl) titleEl.textContent = game.title || "";
    const authorEl = doc.getElementById("game-detail-author");
    if (authorEl) authorEl.textContent = authorLine(t, game);
    const summaryEl = doc.getElementById("game-detail-summary");
    if (summaryEl) {
      summaryEl.textContent = game.summary || "";
      summaryEl.hidden = !game.summary;
    }
    if (typeof doc.title === "string") doc.title = `${game.title || ""} — FYElan (fyelan.com)`;

    if (!source.ok || !source.body || !source.body.source || typeof source.body.source.engineSource !== "string") {
      setStatus("g.error");
      return;
    }
    if (!frameModule || typeof frameModule.create !== "function") {
      setStatus("g.error");
      return;
    }

    const mount = frameModule.create(doc, win, {
      id: "public-game-frame",
      className: "generated-frame",
      title: game.title || t("g.play"),
      labels: frameModule.labels(t),
      // D64: the frame mirrors the page theme and follows toggles through its MutationObserver.
      theme: typeof frameModule.themeOf === "function" ? frameModule.themeOf(doc, win) : "light",
      onReady: () => setStatus("g.ready"),
      onError: () => setStatus("g.error"),
    });
    const play = text(doc, "div", "game-page-play");
    play.append(mount.frame);
    holder.replaceChildren(play);
    mount.start(source.body.source.engineSource);
    setStatus("g.loading");
  }

  function renderNotFound(doc, t, holder) {
    const block = text(doc, "div", "game-page-not-found");
    block.append(
      text(doc, "h2", "design-sub", t("g.notFound.title")),
      text(doc, "p", "", t("g.notFound.lead")),
    );
    const link = text(doc, "a", "btn btn-primary", t("g.notFound.cta"));
    link.href = "/g/";
    block.append(link);
    holder.replaceChildren(block);
  }

  /** Entry point on `/g/` and `/g/<slug>`. */
  function init(doc, win) {
    const holder = doc.getElementById("game-page-root");
    if (!holder) return;
    const i18n = win && win.FyelanI18n;
    const language = doc.documentElement && doc.documentElement.lang;
    const t = (key) => (i18n && typeof i18n.translate === "function" ? i18n.translate(language, key) : key);
    const status = doc.getElementById("game-page-status");
    const setStatus = (key) => {
      if (!status) return;
      status.textContent = key ? t(key) : "";
    };
    const { index, slug } = parsePath(win && win.location ? win.location.pathname : "/g/");
    if (index) {
      renderIndex(doc, t, holder, setStatus);
      return;
    }
    renderGame(doc, win, t, holder, setStatus, slug);
  }

  return { PAGE_LIMIT, parsePath, listUrl, listingUrl, sourceUrl, authorLine, init };
});

