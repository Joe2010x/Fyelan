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

  function statCard(doc, labelKey, value) {
    const node = el(doc, "div", "admin-card card");
    node.append(
      el(doc, "div", "admin-card-value", String(value === undefined || value === null ? "0" : value)),
      labelled(doc, "div", "admin-card-label", labelKey),
    );
    return node;
  }

  function renderOverview(doc, data) {
    const cards = doc.getElementById("admin-cards");
    if (!cards) return;
    const users = (data && data.users) || {};
    const sessions = (data && data.sessions) || {};
    const logins = (data && data.logins) || {};
    const games = (data && data.games) || {};
    const errors = (data && data.errors) || {};
    cards.replaceChildren(
      statCard(doc, "admin.card.users", users.total),
      statCard(doc, "admin.card.newUsers", users.new7d),
      statCard(doc, "admin.card.sessions", sessions.active),
      statCard(doc, "admin.card.logins", logins.day),
      statCard(doc, "admin.card.games", games.designs),
      statCard(doc, "admin.card.publicGames", games.public),
      statCard(doc, "admin.card.errors", errors.day),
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
      const passwordBox = doc.getElementById("admin-password");
      const passwordValue = doc.getElementById("admin-password-value");
      let query = "";

      const say = (node, key, isError = false) => {
        if (!node) return;
        node.textContent = key ? translate(doc, key) : "";
        node.dataset.error = String(isError);
      };

      async function loadOverview() {
        const result = await request(fetchImpl, "/api/admin/overview");
        if (!result.ok) {
          if (gate) gate.hidden = false;
          if (workspace) workspace.hidden = true;
          return false;
        }
        if (gate) gate.hidden = true;
        if (workspace) workspace.hidden = false;
        renderOverview(doc, result.body || {});
        renderErrors(doc, result.body || {});
        say(errorsStatus, "");
        return true;
      }

      async function loadUsers() {
        const result = await request(fetchImpl, `/api/admin/users${query ? `?q=${encodeURIComponent(query)}` : ""}`);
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

      async function loadEvents() {
        const result = await request(fetchImpl, "/api/admin/events?kind=admin_action&limit=20");
        if (!result.ok) {
          say(eventsStatus, "admin.note.failed", true);
          return;
        }
        say(eventsStatus, "");
        renderEvents(doc, doc.getElementById("admin-events"), (result.body && result.body.events) || [], "admin.events.empty");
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



