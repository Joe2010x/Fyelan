/**
 * The admin page (`/admin/`, Unit B). It is a thin renderer over `/api/admin/*`: no business rule
 * lives here, and the API refuses a non-admin before any data is sent.
 *
 * UMD so `tests/admin-page.test.js` can drive `init` through a fake DOM and a stubbed `fetch`.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanAdminPage = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  function translate(doc, key) {
    const i18n = root && root.FyelanI18n;
    return i18n && typeof i18n.translate === "function"
      ? i18n.translate(doc.documentElement && doc.documentElement.lang, key)
      : key;
  }

  function el(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function labelled(doc, tag, className, key) {
    const node = el(doc, tag, className);
    node.dataset.i18n = key;
    node.textContent = translate(doc, key);
    return node;
  }

  function formatDate(doc, value) {
    if (!value) return "";
    const date = new Date(Number(value));
    if (Number.isNaN(date.getTime())) return "";
    try {
      return date.toLocaleDateString(doc.documentElement && doc.documentElement.lang ? doc.documentElement.lang : undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return date.toISOString().slice(0, 16).replace("T", " ");
    }
  }

  async function request(fetchImpl, path, method = "GET", body) {
    try {
      const response = await fetchImpl(path, {
        method,
        credentials: "same-origin",
        headers: body === undefined
          ? { accept: "application/json" }
          : { accept: "application/json", "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = response.status === 204 ? null : await response.json().catch(() => null);
      return { ok: Boolean(response.ok), status: response.status, body: data };
    } catch {
      return { ok: false, status: 0, body: null };
    }
  }

  function statCard(doc, labelKey, value, detail, onDetail) {
    const node = el(doc, "button", "admin-card card");
    node.type = "button";
    node.dataset.detail = detail;
    node.append(
      el(doc, "div", "admin-card-value", String(value === undefined || value === null ? "0" : value)),
      labelled(doc, "div", "admin-card-label", labelKey),
    );
    if (typeof onDetail === "function") node.addEventListener("click", () => onDetail(detail));
    return node;
  }

  function renderOverview(doc, data, onDetail) {
    const cards = doc.getElementById("admin-cards");
    if (!cards) return;
    const users = (data && data.users) || {};
    const sessions = (data && data.sessions) || {};
    const logins = (data && data.logins) || {};
    const games = (data && data.games) || {};
    const errors = (data && data.errors) || {};
    cards.replaceChildren(
      statCard(doc, "admin.card.users", users.total, "users", onDetail),
      statCard(doc, "admin.card.newUsers", users.new7d, "new-users", onDetail),
      statCard(doc, "admin.card.sessions", sessions.active, "sessions", onDetail),
      statCard(doc, "admin.card.logins", logins.day, "logins", onDetail),
      statCard(doc, "admin.card.games", games.builds, "games", onDetail),
      statCard(doc, "admin.card.publicGames", games.public, "public", onDetail),
      statCard(doc, "admin.card.errors", errors.day, "errors", onDetail),
    );

    const runtime = doc.getElementById("admin-runtime");
    if (!runtime) return;
    const health = data && data.runtime;
    if (!health) {
      runtime.textContent = translate(doc, "admin.runtime.unknown");
      runtime.dataset.state = "unknown";
    } else if (health.ok) {
      runtime.textContent = translate(doc, "admin.runtime.line")
        .replace("{rooms}", String(health.rooms ?? "?"))
        .replace("{connections}", String(health.connections ?? "?"));
      runtime.dataset.state = "ok";
    } else {
      runtime.textContent = translate(doc, "admin.runtime.down");
      runtime.dataset.state = "down";
    }
  }

  function eventRow(doc, event) {
    const row = el(doc, "li", "admin-event");
    row.append(el(doc, "span", "admin-event-main", `${event.kind || ""} ${event.route || ""}`.trim()));
    const meta = [
      event.status === null || event.status === undefined ? null : `HTTP ${event.status}`,
      event.code || null,
      formatDate(doc, event.createdAt),
    ].filter(Boolean).join(" · ");
    row.append(el(doc, "span", "admin-event-meta", meta));
    return row;
  }

  function renderEvents(doc, holder, items, emptyKey) {
    if (!holder) return;
    if (!items || items.length === 0) {
      holder.replaceChildren(labelled(doc, "li", "profile-empty", emptyKey));
      return;
    }
    holder.replaceChildren(...items.map((item) => eventRow(doc, item)));
  }

  function renderErrors(doc, data) {
    renderEvents(
      doc,
      doc.getElementById("admin-errors"),
      (data && data.errors && data.errors.recent) || [],
      "admin.errors.empty",
    );
  }

  function detailRow(doc, main, meta) {
    const row = el(doc, "li", "admin-event");
    row.append(el(doc, "span", "admin-event-main", main));
    row.append(el(doc, "span", "admin-event-meta", meta));
    return row;
  }

  /** The drill-down panel: sessions and recent builds have no permanent section of their own. */
  function renderDetails(doc, titleKey, rows, emptyKey) {
    const panel = doc.getElementById("admin-details");
    if (!panel) return;
    panel.hidden = false;
    const title = doc.getElementById("admin-details-title");
    if (title) {
      title.dataset.i18n = titleKey;
      title.textContent = translate(doc, titleKey);
    }
    const status = doc.getElementById("admin-details-status");
    if (status) {
      status.textContent = "";
      status.dataset.error = "false";
    }
    const body = doc.getElementById("admin-details-body");
    if (!body) return;
    if (!rows || rows.length === 0) {
      body.replaceChildren(labelled(doc, "li", "profile-empty", emptyKey));
      return;
    }
    body.replaceChildren(...rows.map((row) => detailRow(doc, row.main, row.meta)));
  }

  function userState(doc, user) {
    return user.banned
      ? labelled(doc, "span", "status-pill status-rose", "admin.user.banned")
      : labelled(doc, "span", "status-pill status-emerald", "admin.user.active");
  }

  function userRow(doc, user, handlers) {
    const row = el(doc, "div", "admin-user");

    const main = el(doc, "div", "admin-user-main");
    const name = el(doc, "div", "admin-user-name", user.name || user.email || user.id);
    const meta = el(doc, "div", "admin-user-meta");
    meta.append(
      el(doc, "span", "", `${user.email || ""} · `),
      labelled(doc, "span", "", "admin.user.games"),
      el(doc, "span", "", ` ${user.listings || 0} (`),
      labelled(doc, "span", "", "admin.user.public"),
      el(doc, "span", "", ` ${user.publicGames || 0})`),
    );
    const seen = el(doc, "div", "admin-user-meta");
    seen.append(
      labelled(doc, "span", "", "admin.user.lastSeen"),
      el(doc, "span", "", ` ${formatDate(doc, user.lastSessionAt) || "—"}`),
    );
    main.append(name, meta, seen, userState(doc, user));

    const actions = el(doc, "div", "admin-user-actions");
    const button = (id, key, handler) => {
      const node = el(doc, "button", "btn btn-outline btn-sm", translate(doc, key));
      node.type = "button";
      node.dataset.action = id;
      node.addEventListener("click", handler);
      actions.append(node);
    };
    if (user.banned) {
      button("unban", "admin.users.unban", () => handlers.unban(user));
    } else {
      button("ban", "admin.users.ban", () => handlers.ban(user));
    }
    button("reset", "admin.users.reset", () => handlers.reset(user));
    button("delete", "admin.users.delete", () => handlers.remove(user));

    row.append(main, actions);
    return row;
  }

  function renderUsers(doc, users, handlers) {
    const holder = doc.getElementById("admin-users");
    if (!holder) return;
    if (!users || users.length === 0) {
      holder.replaceChildren(labelled(doc, "p", "profile-empty", "admin.users.empty"));
      return;
    }
    holder.replaceChildren(...users.map((user) => userRow(doc, user, handlers)));
  }

  return {
    init(doc, win) {
      if (!doc || !win) return;
      const fetchImpl = typeof win.fetch === "function" ? win.fetch.bind(win) : null;
      if (!fetchImpl) return;

      const gate = doc.getElementById("admin-gate");
      const workspace = doc.getElementById("admin-workspace");
      const usersStatus = doc.getElementById("admin-users-status");
      const eventsStatus = doc.getElementById("admin-events-status");
      const errorsStatus = doc.getElementById("admin-errors-status");
      const detailsStatus = doc.getElementById("admin-details-status");
      const passwordBox = doc.getElementById("admin-password");
      const passwordValue = doc.getElementById("admin-password-value");
      let query = "";
      let days = null;

      const say = (node, key, isError = false) => {
        if (!node) return;
        node.textContent = key ? translate(doc, key) : "";
        node.dataset.error = String(isError);
      };

      function scrollTo(id) {
        const node = doc.getElementById(id);
        if (node && typeof node.scrollIntoView === "function") {
          node.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }

      function hideDetails() {
        const panel = doc.getElementById("admin-details");
        if (panel) panel.hidden = true;
      }

      async function loadOverview() {
        const result = await request(fetchImpl, "/api/admin/overview");
        if (!result.ok) {
          if (gate) gate.hidden = false;
          if (workspace) workspace.hidden = true;
          return false;
        }
        if (gate) gate.hidden = true;
        if (workspace) workspace.hidden = false;
        renderOverview(doc, result.body || {}, onDetail);
        renderErrors(doc, result.body || {});
        say(errorsStatus, "");
        return true;
      }

      async function loadUsers() {
        const params = [];
        if (query) params.push(`q=${encodeURIComponent(query)}`);
        if (days) params.push(`days=${days}`);
        const suffix = params.length > 0 ? `?${params.join("&")}` : "";
        const result = await request(fetchImpl, `/api/admin/users${suffix}`);
        if (!result.ok) {
          say(usersStatus, "admin.note.failed", true);
          return;
        }
        say(usersStatus, "");
        const handlers = {
          async ban(user) {
            const reason = typeof win.prompt === "function" ? win.prompt(translate(doc, "admin.users.banReason"), "") : "";
            if (reason === null) return;
            const done = await request(fetchImpl, `/api/admin/users/${encodeURIComponent(user.id)}/ban`, "POST", { reason: String(reason || "") });
            if (!done.ok) {
              say(usersStatus, "admin.note.failed", true);
              return;
            }
            await Promise.all([loadUsers(), loadOverview()]);
            say(usersStatus, "admin.note.banned");
          },
          async unban(user) {
            const done = await request(fetchImpl, `/api/admin/users/${encodeURIComponent(user.id)}/unban`, "POST");
            if (!done.ok) {
              say(usersStatus, "admin.note.failed", true);
              return;
            }
            await Promise.all([loadUsers(), loadOverview()]);
            say(usersStatus, "admin.note.unbanned");
          },
          async reset(user) {
            const done = await request(fetchImpl, `/api/admin/users/${encodeURIComponent(user.id)}/reset-password`, "POST");
            if (!done.ok || !done.body || !done.body.password) {
              say(usersStatus, "admin.note.failed", true);
              return;
            }
            if (passwordBox) passwordBox.hidden = false;
            if (passwordValue) passwordValue.textContent = done.body.password;
            say(usersStatus, "admin.note.password");
          },
          async remove(user) {
            const typed = typeof win.prompt === "function" ? win.prompt(translate(doc, "admin.users.deleteConfirm"), "") : "";
            if (typed === null) return;
            if (String(typed).trim().toLowerCase() !== String(user.email || "").toLowerCase()) {
              say(usersStatus, "admin.users.deleteMismatch", true);
              return;
            }
            const done = await request(fetchImpl, `/api/admin/users/${encodeURIComponent(user.id)}`, "DELETE");
            if (!done.ok) {
              say(usersStatus, "admin.note.failed", true);
              return;
            }
            await Promise.all([loadUsers(), loadOverview()]);
            say(usersStatus, "admin.note.deleted");
          },
        };
        renderUsers(doc, (result.body && result.body.users) || [], handlers);
      }

      async function loadEvents(kind = "admin_action") {
        const result = await request(fetchImpl, `/api/admin/events?kind=${encodeURIComponent(kind)}&limit=50`);
        if (!result.ok) {
          say(eventsStatus, "admin.note.failed", true);
          return;
        }
        const labelKeys = {
          login: "admin.events.login",
          error: "admin.events.error",
          admin_action: "admin.events.admin",
        };
        eventsStatus.textContent = translate(doc, labelKeys[kind] || "admin.events.heading");
        eventsStatus.dataset.error = "false";
        renderEvents(doc, doc.getElementById("admin-events"), (result.body && result.body.events) || [], "admin.events.empty");
      }

      async function loadSessions() {
        const result = await request(fetchImpl, "/api/admin/sessions");
        if (!result.ok) {
          say(detailsStatus, "admin.note.failed", true);
          return;
        }
        const rows = ((result.body && result.body.sessions) || []).map((session) => ({
          main: session.name || session.email || session.userId || "?",
          meta: [
            `${translate(doc, "admin.details.created")}: ${formatDate(doc, session.createdAt) || "—"}`,
            `${translate(doc, "admin.details.expires")}: ${formatDate(doc, session.expiresAt) || "—"}`,
            session.userAgent ? session.userAgent : "",
          ].filter(Boolean).join(" · "),
        }));
        renderDetails(doc, "admin.details.sessions", rows, "admin.details.empty");
      }

      async function loadGames() {
        const result = await request(fetchImpl, "/api/admin/games");
        if (!result.ok) {
          say(detailsStatus, "admin.note.failed", true);
          return;
        }
        const rows = ((result.body && result.body.games) || []).map((game) => ({
          main: game.designTitle || game.designId || game.id || "?",
          meta: [
            `${translate(doc, "admin.details.owner")}: ${game.authorName || game.authorEmail || "?"}`,
            `${translate(doc, "admin.details.status")}: ${game.status || "?"}`,
            formatDate(doc, game.createdAt) || "—",
          ].join(" · "),
        }));
        renderDetails(doc, "admin.details.games", rows, "admin.details.empty");
      }

      async function loadErrorEvents() {
        const result = await request(fetchImpl, "/api/admin/events?kind=error&limit=50");
        if (!result.ok) {
          say(errorsStatus, "admin.note.failed", true);
          return;
        }
        say(errorsStatus, "");
        renderEvents(doc, doc.getElementById("admin-errors"), (result.body && result.body.events) || [], "admin.errors.empty");
      }

      function onDetail(kind) {
        if (kind === "users" || kind === "new-users") {
          hideDetails();
          days = kind === "new-users" ? 7 : null;
          loadUsers();
          scrollTo("admin-users");
          return;
        }
        if (kind === "sessions") {
          loadSessions();
          scrollTo("admin-details");
          return;
        }
        if (kind === "games") {
          loadGames();
          scrollTo("admin-details");
          return;
        }
        if (kind === "logins") {
          hideDetails();
          loadEvents("login");
          scrollTo("admin-events");
          return;
        }
        if (kind === "errors") {
          hideDetails();
          loadErrorEvents();
          scrollTo("admin-errors");
          return;
        }
        if (kind === "public" && typeof win.open === "function") {
          win.open("/g/", "_blank", "noopener");
        }
      }

      const form = doc.getElementById("admin-search");
      if (form) {
        form.addEventListener("submit", (event) => {
          if (event && typeof event.preventDefault === "function") event.preventDefault();
          const input = doc.getElementById("admin-search-input");
          query = input ? String(input.value || "").trim() : "";
          loadUsers();
        });
      }

      loadOverview().then((ok) => {
        if (!ok) return;
        loadUsers();
        loadEvents();
      });
    },
  };
});



