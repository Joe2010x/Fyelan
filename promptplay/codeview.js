/**
 * The generated-code view (D46): the files a generated package consists of, as a read-only listing
 * the design page can show and annotate.
 *
 * The engine is not a file on disk — it is a set of functions built by promptplay/generate.js and
 * parameterised by the design (`manifest`, config). This module turns the mounted engine into a
 * readable listing: the design/manifest/ui JSON plus the engine's public verbs, function by function
 * via `Function.prototype.toString`. It is deliberately a *listing*, not a bundle: internal helpers
 * and the closure stay inside the generator, and a line number is a review anchor, not a stable API.
 * Drift is accepted for the MVP — a note keeps the snippet it was written against.
 *
 * UMD; depends on nothing, so `node --test` can exercise it directly.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayCodeview = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  /** The files a note may point at (the draft endpoint keeps the same allow-list). */
  const NOTE_FILES = ["design.json", "manifest.json", "ui.json", "engine.js"];

  /** The engine's public verbs, in the order a reviewer reads them (missing ones are skipped). */
  const VERB_ORDER = [
    "createState", "start", "tap", "move", "slideTo", "softDrop", "rotate",
    "step", "isFinished", "score", "summary", "mount",
  ];

  function pretty(value) {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }

  /** Strip the source file's common indentation so the listing reads like a module, not a closure. */
  function dedent(source) {
    const lines = String(source).replace(/\r\n/g, "\n").split("\n");
    let min = Infinity;
    for (const line of lines) {
      if (!line.trim()) continue;
      const indent = line.match(/^ */)[0].length;
      if (indent < min) min = indent;
    }
    if (!Number.isFinite(min) || min === 0) return lines.join("\n");
    return lines.map((line) => line.slice(min)).join("\n");
  }

  /** The header that keeps the listing honest: what it is, and what it is not. */
  function header({ spec, manifest }) {
    const meta = (spec && spec.meta) || {};
    const name = manifest.name || meta.name || "generated game";
    return [
      `// ${name} — generated engine listing`,
      `// Design: ${meta.id || meta.name || "(unsaved)"} · mechanic: ${manifest.mechanic || "tap"} · runtime: ${manifest.runtime || "browser-1"}`,
      "//",
      "// This is the code that is mounted for this design — read-only. It is produced from the",
      "// engine functions in promptplay/generate.js, parameterised by the design; internal helpers",
      "// and the closure stay inside the generator, so this is a listing, not a standalone bundle.",
      "// Click a line in the design page to leave a change note. Notes are saved with the draft and",
      "// keep the snippet they were written against; an engine update may move a line (drift accepted).",
      "",
    ].join("\n");
  }

  /** The engine functions, in review order, as source. */
  function engineListing(engine) {
    return VERB_ORDER
      .filter((name) => engine && typeof engine[name] === "function")
      .map((name) => {
        const rule = "─".repeat(Math.max(4, 56 - name.length));
        return `// ── ${name} ${rule}\n${dedent(engine[name].toString())}`;
      })
      .join("\n\n");
  }

  /**
   * The generated package as reviewable files: `design.json`, `manifest.json`, `ui.json` and
   * `engine.js`. `{ ok: false, reason }` when there is nothing to list. `engine.js` prefers the
   * emitted build module (`engine.source`, D47) so a note anchors to exactly the code that is
   * published; the older public-verb listing is the fallback for a package without a source.
   */
  function files({ spec, manifest, ui, engine } = {}) {
    if (!manifest || !engine) return { ok: false, reason: "nothing generated yet" };
    const engineContent = typeof engine.source === "string" && engine.source.trim() !== ""
      ? engine.source
      : `${header({ spec, manifest })}\n${engineListing(engine)}\n`;
    return {
      ok: true,
      files: [
        ...(spec ? [{ name: "design.json", language: "json", content: pretty(spec) }] : []),
        { name: "manifest.json", language: "json", content: pretty(manifest) },
        { name: "ui.json", language: "json", content: pretty(ui) },
        { name: "engine.js", language: "javascript", content: engineContent },
      ],
    };
  }

  /** The markdown a user can hand to the engine maintainer: one section per note, with its snippet. */
  function buildReport({ spec, manifest, notes } = {}) {
    const meta = (spec && spec.meta) || {};
    const name = (manifest && manifest.name) || meta.name || "generated game";
    const list = Array.isArray(notes) ? notes : [];
    const lines = [
      `# ${name} — generated code review`,
      "",
      `- design: ${meta.id || meta.name || "(unsaved)"}`,
      `- mechanic: ${(manifest && manifest.mechanic) || "tap"}`,
      `- runtime: ${(manifest && manifest.runtime) || "browser-1"}`,
      `- notes: ${list.length}`,
      "",
    ];
    if (list.length === 0) {
      lines.push("_No notes yet._", "");
      return lines.join("\n");
    }
    for (const note of list) {
      lines.push(`## ${note.file}:${note.line}`, "");
      if (note.snippet) lines.push("```", note.snippet, "```", "");
      lines.push(note.text || "(no text)", "");
    }
    return lines.join("\n");
  }

  return { NOTE_FILES, VERB_ORDER, files, buildReport };
});
