/**
 * The account page: sign in/out, profile identity (nickname, avatar, signature), password, and the
 * aggregated game record. Data comes from Better Auth (`/api/auth/*`) and the profile API
 * (`/api/profile/summary`); the avatar set comes from `scripts/avatars.js`.
 */
(function () {
  const i18n = window.FyelanI18n;
  const avatars = window.FyelanAvatars;
  const catalog = window.FyelanGames;
  const doc = document;

  const authPanel = document.getElementById("auth-panel");
  const profilePanel = document.getElementById("profile-panel");
  const message = document.getElementById("account-message");
  const avatarPicker = document.getElementById("avatar-picker");
  const profileAvatar = document.getElementById("profile-avatar");
  const statsEl = document.getElementById("profile-stats");
  const gamesEl = document.getElementById("profile-games");
  const recentEl = document.getElementById("profile-recent");

  const icons = { mastermind: "🔐", dino: "🦖", gomoku: "⚫" };
  let selectedAvatar = null;

  const t = (key) => (i18n ? i18n.translate(doc.documentElement.lang, key) : key);

  function el(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** An element that retranslates itself when the language switch runs (data-i18n). */
  function labelled(tag, className, key) {
    const node = el(tag, className);
    node.dataset.i18n = key;
    node.textContent = t(key);
    return node;
  }

  function showMessage(text, isError = false) {
    message.textContent = text;
    message.dataset.error = String(isError);
  }

  async function request(path, body) {
    const response = await fetch(`/api/auth/${path}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(result?.message || result?.error || "The request could not be completed.");
    }
    return result;
  }

  async function fetchSummary() {
    try {
      const response = await fetch("/api/profile/summary", {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      if (!response.ok) return null;
      return await response.json().catch(() => null);
    } catch {
      return null;
    }
  }

  function formValues(form) {
    return Object.fromEntries(new FormData(form).entries());
  }

  /** A relative return path from `?next=` (the Studio's gate sends one). Never an open redirect. */
  function nextPath() {
    try {
      const next = new URLSearchParams(window.location.search).get("next");
      return next && next.startsWith("/") && !next.startsWith("//") ? next : null;
    } catch {
      return null;
    }
  }

  function formatDate(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    try {
      return date.toLocaleDateString(doc.documentElement.lang || undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
    } catch {
      return date.toISOString().slice(0, 10);
    }
  }

  function formatRate(rate) {
    if (typeof rate !== "number" || !Number.isFinite(rate)) return "—";
    return `${Math.round(rate * 100)}%`;
  }

  function avatarFor(user) {
    if (!avatars) return null;
    const id = user && user.avatar ? user.avatar : avatars.defaultFor(user ? user.id : "");
    return avatars.resolve(id);
  }

  function paintAvatar(node, avatar) {
    if (!node || !avatar) return;
    node.textContent = avatar.emoji;
    node.style.setProperty("--avatar-hue", String(avatar.hue));
  }
  function renderAvatarPicker(selectedId) {
    if (!avatars || !avatarPicker) return;
    selectedAvatar = selectedId;
    const buttons = avatars.list().map((avatar) => {
      const button = el("button", "avatar-option");
      button.type = "button";
      button.dataset.avatar = avatar.id;
      button.setAttribute("aria-label", avatar.id);
      button.setAttribute("aria-pressed", String(avatar.id === selectedId));
      const chip = el("span", "avatar", avatar.emoji);
      chip.style.setProperty("--avatar-hue", String(avatar.hue));
      button.append(chip);
      button.addEventListener("click", () => {
        selectedAvatar = avatar.id;
        Array.from(avatarPicker.querySelectorAll(".avatar-option")).forEach((node) => {
          node.setAttribute("aria-pressed", String(node.dataset.avatar === avatar.id));
        });
        paintAvatar(profileAvatar, avatars.resolve(avatar.id));
      });
      return button;
    });
    avatarPicker.replaceChildren(...buttons);
  }

  function gameMeta(id) {
    const game = catalog && typeof catalog.getGame === "function" ? catalog.getGame(id) : null;
    const key = game && game.i18n ? game.i18n.title : null;
    return { icon: icons[id] || "🎮", titleKey: key, title: key ? t(key) : id };
  }

  function renderProfile(user) {
    const avatar = avatarFor(user);
    paintAvatar(profileAvatar, avatar);
    renderAvatarPicker(avatar ? avatar.id : null);

    const nameDisplay = doc.getElementById("profile-name-display");
    if (nameDisplay) nameDisplay.textContent = user.name || "";
    const bioDisplay = doc.getElementById("profile-bio-display");
    if (bioDisplay) bioDisplay.textContent = user.bio || "";
    const nameInput = doc.getElementById("profile-name");
    if (nameInput) nameInput.value = user.name || "";
    const bioInput = doc.getElementById("profile-bio");
    if (bioInput) bioInput.value = user.bio || "";
    const emailEl = doc.getElementById("profile-email");
    if (emailEl) emailEl.textContent = user.email || "";

    const meta = doc.getElementById("profile-meta");
    if (meta) {
      meta.replaceChildren(
        labelled("span", "", "account.joined"),
        el("span", "profile-meta-rest", ` ${formatDate(user.createdAt)}`),
      );
    }
  }

  function renderStats(summary) {
    if (!statsEl) return;
    const totals = (summary && summary.totals) || { played: 0, wins: 0, winRate: null };
    const tiles = [
      { key: "account.stats.played", value: String(totals.played || 0) },
      { key: "account.stats.wins", value: String(totals.wins || 0) },
      { key: "account.stats.winRate", value: formatRate(totals.winRate) },
    ];
    statsEl.replaceChildren(
      ...tiles.map((tile) => {
        const card = el("div", "stat-tile");
        card.append(el("div", "stat-value", tile.value), labelled("div", "stat-label", tile.key));
        return card;
      }),
    );
  }

  function renderGames(summary) {
    if (!gamesEl) return;
    const games = ((summary && summary.games) || []).filter((game) => game.played > 0);
    if (games.length === 0) {
      gamesEl.replaceChildren(labelled("p", "profile-empty", "account.games.empty"));
      return;
    }
    gamesEl.replaceChildren(
      ...games.map((game) => {
        const meta = gameMeta(game.id);
        const card = el("article", "profile-game");
        const head = el("div", "profile-game-head");
        head.append(el("span", "profile-game-icon", meta.icon));
        head.append(meta.titleKey ? labelled("h4", "", meta.titleKey) : el("h4", "", game.id));
        const line = el("p", "profile-game-stats");
        line.textContent = `${game.played} ${t("account.games.played")} · ${game.wins} ${t("account.games.wins")} · ${formatRate(game.winRate)}`;
        card.append(head, line);
        if (game.best !== null && game.best !== undefined) {
          card.append(el("p", "profile-game-best", `${t("account.games.best")}: ${game.best}`));
        }
        return card;
      }),
    );
  }

  function renderRecent(summary) {
    if (!recentEl) return;
    const recent = (summary && summary.recent) || [];
    if (recent.length === 0) {
      recentEl.replaceChildren(labelled("li", "profile-empty", "account.recent.empty"));
      return;
    }
    recentEl.replaceChildren(
      ...recent.map((entry) => {
        const row = el("li", "record-row");
        const meta = gameMeta(entry.gameId);
        const name = el("span", "record-game");
        if (meta.titleKey) {
          name.dataset.i18n = meta.titleKey;
          name.textContent = meta.title;
        } else {
          name.textContent = entry.gameId;
        }
        const resultKeys = {
          win: "account.result.win",
          loss: "account.result.loss",
          draw: "account.result.draw",
          run: "account.result.run",
        };
        const resultKey = resultKeys[entry.result] || "account.result.draw";
        const pill = labelled("span", `record-pill record-${entry.result}`, resultKey);
        const bits = [];
        if (entry.detail) bits.push(entry.detail);
        if (entry.score !== null && entry.score !== undefined) bits.push(`${t("account.recent.score")} ${entry.score}`);
        const when = formatDate(entry.playedAt);
        if (when) bits.push(when);
        row.append(name, pill, el("span", "record-detail", bits.join(" · ")));
        return row;
      }),
    );
  }

  async function refresh() {
    try {
      const session = await request("get-session");
      const user = session && session.user;
      authPanel.hidden = Boolean(user);
      profilePanel.hidden = !user;
      if (!user) {
        showMessage("");
        return;
      }
      renderProfile(user);
      const summary = await fetchSummary();
      renderStats(summary);
      renderGames(summary);
      renderRecent(summary);
      showMessage(`Signed in as ${user.name || user.email}.`);
    } catch (error) {
      showMessage(error.message, true);
    }
  }

  doc.getElementById("sign-in-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await request("sign-in/email", formValues(form));
      form.reset();
      await refresh();
      const next = nextPath();
      if (next) window.location.assign(next);
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  doc.getElementById("sign-up-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await request("sign-up/email", formValues(form));
      form.reset();
      await refresh();
      const next = nextPath();
      if (next) window.location.assign(next);
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  doc.getElementById("profile-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = formValues(event.currentTarget);
    const payload = { name: values.name };
    if (values.bio !== undefined) payload.bio = values.bio;
    if (selectedAvatar) payload.avatar = selectedAvatar;
    try {
      await request("update-user", payload);
      await refresh();
      showMessage("Your profile has been saved.");
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  doc.getElementById("password-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await request("change-password", { ...formValues(form), revokeOtherSessions: true });
      form.reset();
      showMessage("Your password has been updated. Other sessions were signed out.");
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  doc.getElementById("sign-out-button").addEventListener("click", async () => {
    try {
      await request("sign-out", {});
      await refresh();
      showMessage("You have signed out.");
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  refresh();


})();
