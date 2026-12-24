/**
 * The sandboxed game frame (D51), shared by the Game Studio and the public game page (`/g/<slug>`).
 *
 * One srcdoc and one CSP is the security boundary for generated engine code: an opaque origin
 * (`allow-scripts`, no same-origin), no network and no storage, and a fixed platform chrome (D64:
 * top bar with the difficulty slot and HUD, the `#game-surface` stage, footer with status/controls
 * and the win/lose overlay). The engine contract's `mount(document, window, labels, ui)` renders
 * into those nodes; `#game-surface`, `#game-score` and `#game-restart` stay for older engines. The
 * point of this file is that there is exactly one copy of that document string — a second page
 * cannot drift into a weaker sandbox.
 *
 * UMD so `node --test` can read the document without a DOM.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanGameFrame = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  // Pages deployed before the uikit script tag (cached HTML, older /g pages) still need the kit for
  // engines that call ui.*: load it on demand when the global is missing. The kit source is read
  // at init time, so a late load still reaches the next frame init.
  if (root && root.document && !root.FyelanPromptPlayUI && typeof root.document.createElement === "function") {
    try {
      const script = root.document.createElement("script");
      script.src = "/promptplay/uikit.js";
      script.async = true;
      const host = root.document.head || root.document.documentElement;
      if (host && typeof host.appendChild === "function") host.appendChild(script);
    } catch {
      // the kit stays optional; the convention checks / frame error explain a missing ui
    }
  }
  // D64: the frame owns the chrome. The shell is platform CSS with `--pp-*` tokens that mirror the
  // site's styles/main.css (a drift test pins them), so light and dark theme both work inside the
  // iframe. The engine never builds the top bar, HUD, footer or overlay — it renders into them.
  const DOCUMENT = [
    "<!doctype html><html><head><meta charset=\"utf-8\">",
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'\">",
    "<style>",
    ":root{--pp-bg:#ffffff;--pp-bg-elevated:#ffffff;--pp-bg-muted:#f6f8fc;--pp-text:#172033;--pp-text-muted:#5e687b;--pp-border:#e6eaf1;--pp-accent:#e85d3f;--pp-accent-soft:#fff0eb;--pp-indigo:#6258d9;--pp-indigo-soft:#f0efff;--pp-emerald:#138767;--pp-emerald-soft:#eaf8f2;--pp-shadow-sm:0 1px 2px rgba(20, 22, 26, 0.04);--pp-shadow-md:0 18px 48px -20px rgba(33, 48, 77, 0.2);}",
    "html[data-theme=\"dark\"]{--pp-bg:#0c0e12;--pp-bg-elevated:#141820;--pp-bg-muted:#1b202b;--pp-text:#f3f4f6;--pp-text-muted:#9ca3af;--pp-border:#252b38;--pp-accent:#ff6b3d;--pp-accent-soft:rgba(255, 107, 61, 0.14);--pp-indigo:#818cf8;--pp-indigo-soft:rgba(129, 140, 248, 0.14);--pp-emerald:#34d399;--pp-emerald-soft:rgba(52, 211, 153, 0.14);--pp-shadow-sm:0 1px 2px rgba(0, 0, 0, 0.25);--pp-shadow-md:0 16px 40px -12px rgba(0, 0, 0, 0.45);}",
    "html,body{margin:0;height:100%;font-family:system-ui,-apple-system,\"Segoe UI\",Roboto,sans-serif;color:var(--pp-text);background:var(--pp-bg)}",
    "body{box-sizing:border-box}",
    "#pp-shell{position:relative;display:flex;flex-direction:column;gap:8px;height:100%;padding:8px;box-sizing:border-box}",
    "#pp-top{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:34px;flex-wrap:wrap}",
    "#pp-difficulty{display:flex;align-items:center;gap:6px;flex-wrap:wrap}#pp-difficulty:empty{display:none}",
    "#pp-hud{display:flex;align-items:center;gap:8px;margin-left:auto}",
    "#game-score{font-weight:600;text-align:right;color:var(--pp-text)}",
    "#game-surface{flex:1;min-height:200px;display:flex;align-items:center;justify-content:center;border-radius:10px;background:var(--pp-bg-muted);overflow:auto;position:relative}",
    "#pp-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:32px}",
    "#pp-status{min-height:1.4em;font-weight:600;color:var(--pp-text-muted)}#pp-status:empty{visibility:hidden}",
    "#pp-controls{display:flex;gap:6px;margin-left:auto}",
    "button{font:inherit;color:inherit}",
    "#game-restart{padding:.4rem .8rem;border:1px solid var(--pp-border);border-radius:.5rem;background:var(--pp-bg-elevated);color:var(--pp-text);cursor:pointer}",
    "#game-restart:hover,#pp-again:hover{filter:brightness(1.05)}",
    "#game-restart:focus-visible,#pp-again:focus-visible{outline:2px solid var(--pp-accent);outline-offset:2px}",
    "#pp-overlay{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;border-radius:12px;background:color-mix(in srgb,var(--pp-bg) 72%,transparent);z-index:20}",
    "#pp-overlay[hidden]{display:none}",
    "#pp-overlay[data-open=\"true\"]{animation:pp-fade .18s ease-out}",
    "#pp-overlay[data-open=\"true\"] .pp-overlay-card{animation:pp-pop .24s ease-out}",
    ".pp-overlay-card{display:flex;flex-direction:column;align-items:center;gap:10px;min-width:200px;max-width:320px;padding:18px 20px;border:1px solid var(--pp-border);border-radius:16px;background:var(--pp-bg-elevated);box-shadow:var(--pp-shadow-md);text-align:center}",
    "#pp-overlay[data-outcome=\"win\"] .pp-overlay-card{border-color:var(--pp-emerald)}",
    "#pp-overlay[data-outcome=\"lose\"] .pp-overlay-card{border-color:var(--pp-accent)}",
    "#pp-overlay-title{font-size:1.25rem;font-weight:700;color:var(--pp-text)}",
    "#pp-overlay[data-outcome=\"win\"] #pp-overlay-title{color:var(--pp-emerald)}",
    "#pp-overlay[data-outcome=\"lose\"] #pp-overlay-title{color:var(--pp-accent)}",
    "#pp-overlay-detail{color:var(--pp-text-muted);font-weight:600}#pp-overlay-detail:empty{display:none}",
    "#pp-again{padding:.5rem 1rem;border:1px solid transparent;border-radius:.6rem;background:var(--pp-accent);color:#ffffff;font-weight:600;cursor:pointer}",
    "@keyframes pp-fade{from{opacity:0}to{opacity:1}}",
    "@keyframes pp-pop{from{opacity:0;transform:translateY(6px) scale(.96)}to{opacity:1;transform:none}}",
    "@media (prefers-reduced-motion: reduce){#pp-overlay[data-open=\"true\"],#pp-overlay[data-open=\"true\"] .pp-overlay-card{animation:none}}",
    "</style>",
    "</head><body>",
    // The fixed chrome (Option A of the shell design): the uikit reads these nodes through
    // resolveChrome(doc); legacy engines that only touch #game-surface/#game-score/#game-restart
    // keep working because those three ids still exist.
    "<div id=\"pp-shell\" data-ui=\"shell\">",
    "<header id=\"pp-top\" data-region=\"top\"><div id=\"pp-difficulty\" data-slot=\"difficulty\"></div><div id=\"pp-hud\" data-slot=\"hud\"><div id=\"game-score\" data-ui=\"hud\"></div></div></header>",
    "<main id=\"game-surface\" data-region=\"stage\"></main>",
    "<footer id=\"pp-footer\" data-region=\"footer\"><div id=\"pp-status\" data-slot=\"status\"></div><div id=\"pp-controls\" data-slot=\"controls\"><button id=\"game-restart\" type=\"button\">Restart</button></div></footer>",
    "<div id=\"pp-overlay\" data-ui=\"overlay\" data-open=\"false\" hidden><div class=\"pp-overlay-card\"><div id=\"pp-overlay-title\"></div><div id=\"pp-overlay-detail\"></div><button id=\"pp-again\" type=\"button\">Play again</button></div></div>",
    "</div>",
    "<script>",
    "var handle = null; var url = null; var kitUrl = null; var againBtn = null;",
    "document.addEventListener('pointerdown', function () { try { window.focus(); } catch (error) {} });",
    "function post(type, payload) { parent.postMessage(Object.assign({ type: type }, payload || {}), '*'); }",
    "function setTheme(theme) { if (theme !== 'dark' && theme !== 'light') return; try { document.documentElement.setAttribute('data-theme', theme); } catch (error) {} }",
    "function restartGame() { try { if (handle && handle.restart) handle.restart(); } catch (error) { post('error', { message: String(error && error.message || error) }); } }",
    "againBtn = document.getElementById('pp-again');",
    "if (againBtn) againBtn.addEventListener('click', restartGame);",
    "addEventListener('message', function (event) {",
    "  if (event.source !== parent) return;",
    "  var data = event.data || {};",
    "  if (data.type === 'init') { init(data); }",
    "  else if (data.type === 'theme') { setTheme(data.theme); }",
    "  else if (data.type === 'restart') { restartGame(); }",
    "  else if (data.type === 'stop') { try { if (handle && handle.stop) handle.stop(); } catch (error) {} if (url) { URL.revokeObjectURL(url); url = null; } if (kitUrl) { URL.revokeObjectURL(kitUrl); kitUrl = null; } }",
    "});",
    "function init(data) {",
    "  try {",
    "    if (url) { URL.revokeObjectURL(url); url = null; }",
    "    if (kitUrl) { URL.revokeObjectURL(kitUrl); kitUrl = null; }",
    "    setTheme(data.theme);",
    "    var restart = document.getElementById('game-restart');",
    "    if (restart) restart.textContent = (data.labels && data.labels.restart) || 'Restart';",
    "    if (againBtn) againBtn.textContent = (data.labels && data.labels.playAgain) || 'Play again';",
    "    var overlay = document.getElementById('pp-overlay');",
    "    if (overlay) { overlay.setAttribute('data-open', 'false'); overlay.setAttribute('hidden', ''); }",
    "    url = URL.createObjectURL(new Blob([String(data.source || '')], { type: 'text/javascript' }));",
    "    var kitPromise = Promise.resolve(null);",
    "    if (data.kit) {",
    "      kitUrl = URL.createObjectURL(new Blob([String(data.kit)], { type: 'text/javascript' }));",
    "      kitPromise = import(kitUrl).then(function (loaded) { return loaded.default || loaded; }).catch(function () { return null; });",
    "    }",
    "    Promise.all([import(url), kitPromise]).then(function (loaded) {",
    "      var mod = loaded[0]; var ui = loaded[1];",
    "      handle = mod.mount(document, window, data.labels || {}, ui) || {};",
    "      try { window.focus(); } catch (error) {}",
    "      post('ready', { manifest: mod.manifest });",
    "    }).catch(function (error) { post('error', { message: String(error && error.message || error) }); });",
    "  } catch (error) { post('error', { message: String(error && error.message || error) }); }",
    "}",
    "</script></body></html>",
  ].join("");

  /**
   * The UI kit module source for the frame (D62): the loaded kit's factory, serialized as an ES
   * module. The frame imports it from a blob URL (CSP allows `blob:`) and passes the result to
   * `mount(doc, win, labels, ui)`. When the page did not load the kit the message stays kit-less,
   * exactly like before the kit existed.
   */
  function kitModuleSource(win) {
    try {
      const api = win && win.FyelanPromptPlayUI;
      if (!api || typeof api.factory !== "function") return "";
      return `export default (${String(api.factory)})();`;
    } catch {
      return "";
    }
  }

  /** The labels a mounted engine may render; `t` is the page's translate function. */
  function labels(t) {
    return {
      tap: t("pp.play.tap"),
      moves: t("pp.play.moves"),
      solved: t("pp.play.solved"),
      lines: t("pp.play.lines"),
      over: t("pp.play.over"),
      mistakes: t("pp.play.mistakes"),
      sudokuSolved: t("pp.play.sudokuSolved"),
      erase: t("pp.play.erase"),
      restart: t("pp.play.restart"),
      score: t("pp.play.score"),
      time: t("pp.play.time"),
      level: t("pp.play.level"),
      best: t("pp.play.best"),
      levelEasy: t("pp.play.levelEasy"),
      levelMedium: t("pp.play.levelMedium"),
      levelHard: t("pp.play.levelHard"),
      win: t("pp.play.win"),
      lose: t("pp.play.lose"),
      timeUp: t("pp.play.timeUp"),
      playAgain: t("pp.play.playAgain"),
    };
  }

  /**
   * The page theme the frame mirrors (D64): `documentElement[data-theme]` when it is "dark" or
   * "light", else the fallback (a page-created `theme` option), else "light". The pages default to
   * light, so the frame does too; a missing/fake documentElement never throws.
   */
  function themeOf(doc, win, fallback) {
    try {
      const el = doc && doc.documentElement;
      if (el && typeof el.getAttribute === "function") {
        const value = el.getAttribute("data-theme");
        if (value === "dark" || value === "light") return value;
      }
    } catch {
      // a fake document without attributes falls back below
    }
    return fallback === "dark" || fallback === "light" ? fallback : "light";
  }

  /**
   * Create a frame and its message plumbing. `start(source)` posts the engine once the frame has
   * loaded (or immediately when it already has); `stop()` ends the game; `destroy()` removes the
   * frame and its listener. `win` is passed in so a fake DOM can drive the same code.
   */
  function create(doc, win, options = {}) {
    const frame = doc.createElement("iframe");
    if (options.id) frame.id = options.id;
    if (options.className) frame.className = options.className;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("title", options.title || "Game");
    frame.setAttribute("srcdoc", DOCUMENT);

    let loaded = false;
    let source = "";
    const docLabels = options.labels || {};
    const resolveTheme = () => themeOf(doc, win, options.theme);
    let theme = resolveTheme();
    let themeObserver = null;

    const post = (message) => {
      const target = frame.contentWindow;
      if (target && typeof target.postMessage === "function") target.postMessage(message, "*");
    };
    const init = () => {
      theme = resolveTheme();
      const message = { type: "init", source, labels: docLabels, theme };
      const kit = (typeof options.kit === "string" && options.kit !== "") ? options.kit : kitModuleSource(win);
      if (kit) message.kit = kit;
      post(message);
    };
    // D64: the frame mirrors the page theme live. The observer is guarded: the Studio's page test and
    // older browsers have no MutationObserver, and the fake document may have no documentElement.
    if (win && typeof win.MutationObserver === "function" && doc && doc.documentElement) {
      try {
        themeObserver = new win.MutationObserver(() => {
          const next = resolveTheme();
          if (next === theme) return;
          theme = next;
          post({ type: "theme", theme: next });
        });
        themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      } catch {
        themeObserver = null;
      }
    }
    const onMessage = (event) => {
      if (!frame.contentWindow || event.source !== frame.contentWindow) return;
      const data = (event && event.data) || {};
      if (data.type === "ready" && typeof options.onReady === "function") options.onReady(data);
      if (data.type === "error" && typeof options.onError === "function") options.onError(data);
    };

    frame.addEventListener("load", () => {
      loaded = true;
      init();
    });
    if (win && typeof win.addEventListener === "function") win.addEventListener("message", onMessage);

    return {
      frame,
      start(nextSource) {
        source = String(nextSource || "");
        if (loaded) init();
      },
      restart() {
        post({ type: "restart" });
      },
      stop() {
        post({ type: "stop" });
      },
      /** Post the current (or a given) theme to the frame; the observer calls this on a toggle. */
      theme(next) {
        const value = next === "dark" || next === "light" ? next : resolveTheme();
        theme = value;
        post({ type: "theme", theme: value });
        return value;
      },
      destroy() {
        if (win && typeof win.removeEventListener === "function") win.removeEventListener("message", onMessage);
        if (themeObserver && typeof themeObserver.disconnect === "function") themeObserver.disconnect();
        post({ type: "stop" });
        if (frame.parentNode && frame.parentNode.removeChild) frame.parentNode.removeChild(frame);
        else if (typeof frame.remove === "function") frame.remove();
      },
    };
  }

  return { DOCUMENT, labels, create, themeOf };
});
