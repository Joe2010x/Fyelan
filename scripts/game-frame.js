/**
 * The sandboxed game frame (D51), shared by the Game Studio and the public game page (`/g/<slug>`).
 *
 * One srcdoc and one CSP is the security boundary for generated engine code: an opaque origin
 * (`allow-scripts`, no same-origin), no network and no storage, and only the three elements the
 * engine contract's `mount(document, window, labels)` expects. The point of this file is that there
 * is exactly one copy of that document string — a second page cannot drift into a weaker sandbox.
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
  const DOCUMENT = [
    "<!doctype html><html><head><meta charset=\"utf-8\">",
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'\">",
    "<style>html,body{margin:0;height:100%;font-family:system-ui,sans-serif;color:inherit;background:transparent}body{display:flex;flex-direction:column;gap:8px;padding:8px;box-sizing:border-box}#game-surface{flex:1;min-height:300px;display:flex;align-items:center;justify-content:center;border-radius:10px;background:rgba(128,128,128,.06);overflow:auto}#game-score{font-weight:600;text-align:center}#game-restart{align-self:center;padding:.4rem .8rem;border:1px solid currentColor;border-radius:.5rem;background:transparent;color:inherit;cursor:pointer;font:inherit}</style>",
    "</head><body>",
    "<div id=\"game-surface\"></div><div id=\"game-score\"></div><button id=\"game-restart\" type=\"button\">Restart</button>",
    "<script>",
    "var handle = null; var url = null; var kitUrl = null;",
    "document.addEventListener('pointerdown', function () { try { window.focus(); } catch (error) {} });",
    "function post(type, payload) { parent.postMessage(Object.assign({ type: type }, payload || {}), '*'); }",
    "addEventListener('message', function (event) {",
    "  if (event.source !== parent) return;",
    "  var data = event.data || {};",
    "  if (data.type === 'init') { init(data); }",
    "  else if (data.type === 'restart') { try { if (handle && handle.restart) handle.restart(); } catch (error) { post('error', { message: String(error && error.message || error) }); } }",
    "  else if (data.type === 'stop') { try { if (handle && handle.stop) handle.stop(); } catch (error) {} if (url) { URL.revokeObjectURL(url); url = null; } if (kitUrl) { URL.revokeObjectURL(kitUrl); kitUrl = null; } }",
    "});",
    "function init(data) {",
    "  try {",
    "    if (url) { URL.revokeObjectURL(url); url = null; }",
    "    if (kitUrl) { URL.revokeObjectURL(kitUrl); kitUrl = null; }",
    "    var restart = document.getElementById('game-restart');",
    "    if (restart) restart.textContent = (data.labels && data.labels.restart) || 'Restart';",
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
    };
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

    const post = (message) => {
      const target = frame.contentWindow;
      if (target && typeof target.postMessage === "function") target.postMessage(message, "*");
    };
    const init = () => {
      const message = { type: "init", source, labels: docLabels };
      const kit = (typeof options.kit === "string" && options.kit !== "") ? options.kit : kitModuleSource(win);
      if (kit) message.kit = kit;
      post(message);
    };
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
      destroy() {
        if (win && typeof win.removeEventListener === "function") win.removeEventListener("message", onMessage);
        post({ type: "stop" });
        if (frame.parentNode && frame.parentNode.removeChild) frame.parentNode.removeChild(frame);
        else if (typeof frame.remove === "function") frame.remove();
      },
    };
  }

  return { DOCUMENT, labels, create };
});
