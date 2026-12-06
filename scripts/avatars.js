/**
 * The avatar locker.
 *
 * A built-in, curated set of identities — no uploads, no files, no object storage. Each entry is an
 * id, an emoji and a hue; that is enough to draw a consistent identity chip anywhere on the site.
 * The chosen id is stored on the user as `avatar` (a Better Auth additional field, src/auth.js).
 *
 * Pure and UMD-wrapped: usable from `node --test` and as a plain `<script>` on the site.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanAvatars = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const AVATARS = [
    { id: "fox", emoji: "🦊", hue: 24 },
    { id: "panda", emoji: "🐼", hue: 210 },
    { id: "frog", emoji: "🐸", hue: 96 },
    { id: "owl", emoji: "🦉", hue: 40 },
    { id: "cat", emoji: "🐱", hue: 38 },
    { id: "penguin", emoji: "🐧", hue: 200 },
    { id: "robot", emoji: "🤖", hue: 260 },
    { id: "ghost", emoji: "👻", hue: 280 },
    { id: "alien", emoji: "👾", hue: 140 },
    { id: "dragon", emoji: "🐲", hue: 120 },
    { id: "rocket", emoji: "🚀", hue: 12 },
    { id: "star", emoji: "🌟", hue: 46 },
    { id: "crown", emoji: "👑", hue: 50 },
    { id: "guitar", emoji: "🎸", hue: 320 },
    { id: "orb", emoji: "🔮", hue: 270 },
    { id: "bolt", emoji: "⚡", hue: 55 },
  ];

  const DEFAULT_ID = AVATARS[0].id;
  const byId = new Map(AVATARS.map((avatar) => [avatar.id, avatar]));

  /** Every avatar, as copies so a caller cannot mutate the locker. */
  function list() {
    return AVATARS.map((avatar) => ({ ...avatar }));
  }

  function has(id) {
    return byId.has(String(id));
  }

  /** The avatar for an id, or the default when the id is missing/unknown. */
  function resolve(id) {
    return { ...(byId.get(String(id)) || byId.get(DEFAULT_ID)) };
  }

  /**
   * A deterministic default from a stable seed (the user id), so a player who never picks one still
   * gets the same face on every device instead of a random one each visit.
   */
  function defaultFor(seed) {
    const text = String(seed || "");
    let hash = 0;
    for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
    return AVATARS[hash % AVATARS.length].id;
  }

  /** The one CSS custom property an avatar chip needs; the colours live in styles/main.css. */
  function style(avatar) {
    return `--avatar-hue:${avatar.hue}`;
  }

  return { AVATARS, DEFAULT_ID, list, has, resolve, defaultFor, style };
});
