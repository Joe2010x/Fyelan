/**
 * The `/play` design entry: a card that appears only for a signed-in account (D14 — guests only
 * browse and play). A design — and its author and star level — attaches to an account, so the
 * entry is hidden until `get-session` resolves a user. This mirrors scripts/account.js: the same
 * Better Auth `get-session` contract, no new auth surface.
 *
 * Pure presentation. Labels come from the shared i18n module and carry `data-i18n`, so a language
 * switch after the card exists still retranslates it.
 */
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const i18n = window.FyelanI18n;
  const doc = document;
  const designSection = doc.getElementById("design");
  const grid = doc.getElementById("design-grid");
  if (!designSection || !grid) return;

  const t = (key) => (i18n ? i18n.translate(doc.documentElement.lang, key) : key);

  function labelled(tag, className, key) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    node.dataset.i18n = key;
    node.textContent = t(key);
    return node;
  }

  function request(path) {
    return fetch(`/api/auth/${path}`, { credentials: "same-origin" })
      .then((response) => (response.status === 204 ? null : response.json().catch(() => null)))
      .catch(() => null);
  }

  /** The single "design a game" card; it links to the design page, it is never a game itself. */
  function designCard() {
    const article = doc.createElement("article");
    article.className = "card venture-card game-card";

    const top = doc.createElement("div");
    top.className = "venture-top";
    const icon = doc.createElement("div");
    icon.className = "venture-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "✨";
    const tag = labelled("span", "status-pill status-amber", "pp.eyebrow");
    top.append(icon, tag);

    const title = labelled("h3", "", "pp.design.title");
    const lead = labelled("p", "", "pp.design.lead");
    const link = doc.createElement("a");
    link.className = "btn btn-accent";
    link.href = "/account/studio";
    link.dataset.i18n = "pp.design.cta";
    link.textContent = t("pp.design.cta");

    article.append(top, title, lead, link);
    return article;
  }

  async function init() {
    const session = await request("get-session");
    if (session && session.user) {
      designSection.hidden = false;
      grid.replaceChildren(designCard());
    } else {
      // A guest only browses and plays: the entry stays hidden (D14).
      designSection.hidden = true;
    }
  }

  init();
})();
