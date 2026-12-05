(function () {
  const root = document.documentElement;
  const i18n = window.FyelanI18n;
  const browserLanguages = navigator.languages && navigator.languages.length
    ? navigator.languages
    : [navigator.language];
  const savedLanguage = localStorage.getItem("fyelan-language");
  const initialLanguage = i18n.resolveLanguage(savedLanguage, browserLanguages);
  i18n.applyLanguage(initialLanguage);

  document.querySelectorAll("[data-language]").forEach((button) => {
    button.addEventListener("click", () => {
      const language = button.dataset.language;
      localStorage.setItem("fyelan-language", language);
      i18n.applyLanguage(language);
    });
  });

  const savedTheme = localStorage.getItem("fyelan-theme");
  // Keep the studio's first visit bright and welcoming; honor an explicit toggle choice.
  const initialTheme = savedTheme || "light";
  root.setAttribute("data-theme", initialTheme);

  const themeToggle = document.getElementById("theme-toggle");
  const updateThemeIcon = (theme) => {
    if (!themeToggle) return;
    const nextTheme = theme === "dark" ? "light" : "dark";
    const label = i18n.translate(root.lang, `theme.${nextTheme}`);
    themeToggle.innerHTML = theme === "dark"
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z"/></svg>';
    themeToggle.setAttribute("aria-label", label);
    themeToggle.setAttribute("title", label);
    themeToggle.setAttribute("aria-pressed", String(theme === "dark"));
  };
  updateThemeIcon(initialTheme);

  if (themeToggle) {
    themeToggle.addEventListener("click", () => {
      const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      localStorage.setItem("fyelan-theme", next);
      updateThemeIcon(next);
    });
  }

  // Mobile menu toggle
  const menuToggle = document.getElementById("mobile-menu-toggle");
  const navLinks = document.getElementById("nav-links");
  if (menuToggle && navLinks) {
    menuToggle.addEventListener("click", () => {
      navLinks.classList.toggle("open");
    });
    navLinks.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => navLinks.classList.remove("open"));
    });
  }

  // Copy email helper + toast
  const toast = document.getElementById("toast");
  let toastTimer;
  const showToast = (msg) => {
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 2200);
  };

  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const text = btn.getAttribute("data-copy");
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        showToast("Copied " + text);
      } catch {
        showToast(text);
      }
    });
  });

  // Interactive preview switcher on landing page
  const demoOutput = document.getElementById("venture-demo-output");
  const demoStatus = document.getElementById("venture-demo-status");
  document.querySelectorAll("[data-demo]").forEach((tab) => {
    tab.addEventListener("click", () => {
      const key = tab.getAttribute("data-demo");
      if (!["game", "board", "gift"].includes(key) || !demoOutput) return;
      document.querySelectorAll("[data-demo]").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      demoOutput.dataset.i18n = `home.demo.${key}.output`;
      if (demoStatus) demoStatus.dataset.i18n = `home.demo.${key}.status`;
      i18n.applyLanguage(root.lang);
    });
  });
})();
