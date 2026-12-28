/**
 * The room page client: a thin reducer over the frames from `game/server.js`.
 *
 * Loaded as a plain script (like the rest of the site, no bundler) and also require-able from
 * `node --test`, so the pure parts — parsing, storage, the frame reducer, the board projection —
 * are covered without a browser. `mount()` is the only part that needs a DOM.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanRoom = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const STORAGE_PREFIX = "fyelan:room:";
  const CODE_PATTERN = /^\/r\/([0-9A-Za-z]{5})\/?$/;

  /** Cell class per stone value, matching the engine's colour order (0 empty, -1 blocked). */
  const STONE_CLASS = ["", "cell-black", "cell-white", "cell-red", "cell-blue"];

  /** Connect Four's own seat colours (1 red, 2 yellow, 3 blue, 4 green). */
  const CONNECT4_CLASS = ["", "cell-red", "cell-yellow", "cell-blue", "cell-green"];

  /** `/r/AB12c` → `AB12c`; anything else → null. */
  function parseRoomCode(pathname) {
    const match = CODE_PATTERN.exec(pathname || "");
    return match ? match[1] : null;
  }

  /**
   * A room code typed by a player: spaces are dropped and case is kept, then it must be exactly
   * five letters/digits (a runtime code). Returns the cleaned code or null.
   */
  function normaliseRoomCode(input) {
    const cleaned = String(input ?? "").replace(/\s+/g, "");
    return /^[0-9A-Za-z]{5}$/.test(cleaned) ? cleaned : null;
  }

  /** A game id is a short lowercase slug; anything else is treated as "no game given". */
  const GAME_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

  /**
   * `/r?game=battleship` → `battleship`; anything that is not a plain game id → null. The page
   * uses it to title the create-a-room panel and to post `{ gameId }`, so a malformed value can
   * never be echoed back into the request.
   */
  function parseRoomGame(search) {
    const query = String(search || "").replace(/^\?/, "");
    for (const pair of query.split("&")) {
      const [rawKey, ...rest] = pair.split("=");
      if (rawKey !== "game") continue;
      let value = rest.join("=");
      try {
        value = decodeURIComponent(value);
      } catch {
        return null;
      }
      return GAME_ID_PATTERN.test(value) ? value : null;
    }
    return null;
  }

  function storageKey(code) {
    return `${STORAGE_PREFIX}${code}`;
  }

  /** The token is the identity (D8); it is kept per room so two rooms do not clash. */
  function readIdentity(storage, code) {
    try {
      const raw = storage.getItem(storageKey(code));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.playerId !== "string" || typeof parsed.token !== "string") {
        return null;
      }
      return { playerId: parsed.playerId, token: parsed.token, name: parsed.name || "" };
    } catch {
      return null;
    }
  }

  function saveIdentity(storage, code, identity) {
    try {
      storage.setItem(
        storageKey(code),
        JSON.stringify({
          playerId: identity.playerId,
          token: identity.token,
          name: identity.name || "",
        }),
      );
    } catch {
      /* private browsing: play as a stranger, nothing breaks */
    }
  }

  function forgetIdentity(storage, code) {
    try {
      storage.removeItem(storageKey(code));
    } catch {
      /* ignore */
    }
  }

  function baseUrl(playUrl, origin) {
    const base = playUrl && playUrl !== "" ? playUrl : origin;
    return String(base).replace(/\/+$/, "");
  }

  function apiUrl(playUrl, path, origin) {
    return `${baseUrl(playUrl, origin)}${path}`;
  }

  function socketUrl(playUrl, code, origin) {
    return `${baseUrl(playUrl, origin).replace(/^http/, "ws")}/r/${code}`;
  }

  function boardUrl(playUrl, code, origin, minMatches) {
    const query = minMatches ? `?minMatches=${encodeURIComponent(minMatches)}` : "";
    return apiUrl(playUrl, `/rooms/${code}/board${query}`, origin);
  }

  function playerBoard(snapshot, playerId) {
    if (!snapshot || !snapshot.match) return null;
    return snapshot.match.players.find((player) => player.id === playerId) || null;
  }

  /**
   * `GET /rooms/<code>/board` → `{ code, matches, players }`, defensively: the page renders what
   * it can and drops anything that is not a well-formed row, so a stale runtime cannot break it.
   */
  function parseBoard(body) {
    const empty = { code: null, matches: 0, players: [] };
    if (!body || typeof body !== "object") return empty;

    const rows = Array.isArray(body.players) ? body.players : [];
    const number = (value) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
    // A rate that is missing is unknown, not zero — `formatRate` renders it as a dash.
    const rate = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);

    return {
      code: typeof body.code === "string" ? body.code : null,
      matches: number(body.matches),
      players: rows
        .filter((row) => row && typeof row.playerId === "string" && typeof row.name === "string")
        .map((row) => ({
          playerId: row.playerId,
          name: row.name,
          wins: number(row.wins),
          played: number(row.played),
          winRate: rate(row.winRate),
        })),
    };
  }

  /** `0.666…` → `"67%"`; a rate that is not a finite number renders as a dash, never `NaN%`. */
  function formatRate(rate) {
    if (typeof rate !== "number" || !Number.isFinite(rate)) return "—";
    return `${Math.round(rate * 100)}%`;
  }

  function attemptsLeft(snapshot, playerId) {
    const board = playerBoard(snapshot, playerId);
    return board ? board.attemptsLeft : null;
  }

  function guessReady(guess, slots) {
    return (
      Array.isArray(guess) &&
      guess.length === slots &&
      guess.every((colour) => Number.isInteger(colour))
    );
  }

  /** Pure reducer over the wire frames, so the client state is testable on its own. */
  function applyFrame(state, frame) {
    if (!frame || typeof frame.t !== "string") return state;

    switch (frame.t) {
      case "ready":
        return { ...state, connected: true, connectionId: frame.connectionId };
      case "welcome":
        return {
          ...state,
          player: frame.player,
          identity: {
            playerId: frame.player.id,
            token: frame.player.token || (state.identity && state.identity.token) || "",
            name: frame.player.name || "",
          },
          snapshot: frame.snapshot,
          error: null,
        };
      case "state":
        return { ...state, snapshot: frame.snapshot, events: frame.events || [], error: null };
      case "left":
        return { ...state, player: null };
      case "error":
        return { ...state, error: { code: frame.code, message: frame.message } };
      default:
        return state;
    }
  }

  function initialState() {
    return {
      connected: false,
      connectionId: null,
      player: null,
      identity: null,
      snapshot: null,
      events: [],
      error: null,
    };
  }

  /** What the result banner should say, as an i18n key plus the winner's name. */
  function describeFinish(snapshot) {
    if (!snapshot || snapshot.phase !== "finished" || !snapshot.match) return null;

    const winner = snapshot.match.winner;
    if (winner) {
      const player = snapshot.players.find((entry) => entry.id === winner);
      return { key: "room.win", name: player ? player.name : "" };
    }
    if (snapshot.match.finishReason === "deadline") return { key: "room.lostDeadline", name: "" };
    if (snapshot.match.finishReason === "abandoned") return { key: "room.lostAbandoned", name: "" };
    return { key: "room.lostAttempts", name: "" };
  }

  /**
   * What the Gomoku status line should say, as an i18n key. A gomoku match carries `yourColor`,
   * `turn`, `phase` and `winnerColor`; returning null means "this is not a gomoku match".
   */
  function gomokuStatus(snapshot) {
    const match = snapshot && snapshot.match;
    if (!match || match.gameId !== "gomoku") return null;
    if (match.phase === "finished") {
      if (match.winnerColor === 0) return { key: "room.gomokuDraw" };
      const won = Boolean(match.yourColor) && match.winnerColor === match.yourColor;
      return { key: won ? "room.gomokuWin" : "room.gomokuLose" };
    }
    if (!match.yourColor) return { key: "room.gomokuSpectator" };
    return { key: match.turn === match.yourColor ? "room.gomokuYourTurn" : "room.gomokuWaitTurn" };
  }

  /**
   * The i18n key naming the stone colour a seat plays, or null for a spectator (colour 0).
   * Gomoku rooms seat up to four players: black, white, red, then blue.
   */
  function gomokuColorKey(color) {
    if (color === 1) return "room.gomokuYouAreBlack";
    if (color === 2) return "room.gomokuYouAreWhite";
    if (color === 3) return "room.gomokuYouAreRed";
    if (color === 4) return "room.gomokuYouAreBlue";
    return null;
  }

  /**
   * The grid a gomoku match is played on. Shaped boards carry their own `rows`/`cols`; the
   * fallback keeps a snapshot from an older server (which only sent `size`) readable.
   */
  function gomokuBoardSize(match) {
    const rows = match && Number.isFinite(match.rows) && match.rows > 0 ? match.rows : 15;
    const cols = match && Number.isFinite(match.cols) && match.cols > 0 ? match.cols : 15;
    return { rows, cols };
  }

  /**
   * The same two projections for Connect Four: a 6×7 gravity grid where a click picks a column.
   * `connect4Status` mirrors `gomokuStatus` so the room page can reuse one status line.
   */
  function connect4Status(snapshot) {
    const match = snapshot && snapshot.match;
    if (!match || match.gameId !== "connect4") return null;
    if (match.phase === "finished") {
      if (match.winnerColor === 0) return { key: "room.connect4Draw" };
      const won = Boolean(match.yourColor) && match.winnerColor === match.yourColor;
      return { key: won ? "room.connect4Win" : "room.connect4Lose" };
    }
    if (!match.yourColor) return { key: "room.connect4Spectator" };
    return { key: match.turn === match.yourColor ? "room.connect4YourTurn" : "room.connect4WaitTurn" };
  }

  function connect4ColorKey(color) {
    if (color === 1) return "room.connect4YouAreRed";
    if (color === 2) return "room.connect4YouAreYellow";
    if (color === 3) return "room.connect4YouAreBlue";
    if (color === 4) return "room.connect4YouAreGreen";
    return null;
  }

  function connect4BoardSize(match) {
    const rows = match && Number.isFinite(match.rows) && match.rows > 0 ? match.rows : 6;
    const cols = match && Number.isFinite(match.cols) && match.cols > 0 ? match.cols : 7;
    return { rows, cols };
  }

  /** A board game uses the shared grid panel; gomoku and connect4 are the two the page knows. */
  function isGridGame(snapshot) {
    return Boolean(snapshot && (snapshot.gameId === "gomoku" || snapshot.gameId === "connect4"));
  }

  /** Battleship has its own two-board panel; `battleshipStatus` mirrors the same status line. */
  function isBattleship(snapshot) {
    return Boolean(snapshot && snapshot.gameId === "battleship");
  }

  function battleshipStatus(snapshot) {
    const match = snapshot && snapshot.match;
    if (!match || match.gameId !== "battleship") return null;
    if (match.phase === "finished") {
      if (!match.winner) return { key: "room.battleshipDraw" };
      const won = match.winner === match.yourId;
      return { key: won ? "room.battleshipWin" : "room.battleshipLose" };
    }
    if (!match.yourId) return { key: "room.battleshipSpectator" };
    return { key: match.turn === match.yourId ? "room.battleshipYourTurn" : "room.battleshipWaitTurn" };
  }

  function battleshipBoardSize(match) {
    const size = match && Number.isFinite(match.size) && match.size > 0 ? match.size : 10;
    return size;
  }

  /**
   * Which host-only controls the page should offer. Both the settings picker and the rematch
   * button only make sense between matches, which is exactly when the scheduler is idle too.
   */
  function hostControls(snapshot) {
    const off = { settings: false, rematch: false };
    if (!snapshot || !snapshot.you) return off;
    if (snapshot.hostId !== snapshot.you.id) return off;
    if (snapshot.phase === "playing") return off;
    return { settings: true, rematch: true };
  }

  /**
   * The i18n keys that title the room page for a game: Code Breaker (the room page's own copy)
   * for mastermind, and the game's catalogue title/lead for every other game.
   */
  function gameHeadingKeys(gameId) {
    const id = String(gameId || "").toLowerCase();
    if (id === "" || id === "mastermind") return { heading: "room.heading", lead: "room.lead" };
    return { heading: `play.${id}.title`, lead: `play.${id}.lead` };
  }

  /** The only part that needs a DOM: rendering, wiring and reconnection. */
  function mount(doc, win) {
    const i18n = win.FyelanI18n;
    const t = (key) => (i18n ? i18n.translate(doc.documentElement.lang, key) : key);
    const byId = (id) => doc.getElementById(id);

    const panels = { create: byId("room-create"), join: byId("join-panel"), game: byId("game-panel") };
    const message = byId("room-message");
    const codeLabel = byId("room-code");
    const roomHeading = byId("room-heading");
    const roomLead = byId("room-lead");
    const playerList = byId("player-list");
    const attemptList = byId("attempt-list");
    const attemptsLeftLabel = byId("attempts-left");
    const statusLabel = byId("room-status");
    const resultPanel = byId("result-panel");
    const resultText = byId("result-text");
    const revealed = byId("revealed");
    const submitBtn = byId("submit-guess");
    const clearBtn = byId("clear-guess");
    const soundBtn = byId("room-sound");
    const slotHost = byId("guess-slots");
    const paletteHost = byId("palette");
    const boardList = byId("board-list");
    const boardMatches = byId("board-matches");
    const boardEmpty = byId("board-empty");
    const mastermindBoard = byId("mastermind-board");
    const mastermindInput = byId("mastermind-input");
    const gomokuPanel = byId("gomoku-panel");
    const gomokuGrid = byId("gomoku-grid");
    const gomokuTurn = byId("gomoku-turn");
    const gomokuColor = byId("gomoku-color");
    const gomokuResult = byId("gomoku-result");
    const gomokuResultText = byId("gomoku-result-text");
    const gomokuMeta = byId("gomoku-meta");
    const gomokuHost = byId("gomoku-host");
    const gomokuShapeSelect = byId("gomoku-shape");
    const gomokuWinSelect = byId("gomoku-win");
    const gomokuApply = byId("gomoku-apply");
    const gomokuRematchRow = byId("gomoku-rematch-row");
    const gomokuRematch = byId("gomoku-rematch");
    const battleshipPanel = byId("battleship-panel");
    const battleshipTargetGrid = byId("battleship-target-grid");
    const battleshipOwnGrid = byId("battleship-own-grid");
    const battleshipTurn = byId("battleship-turn");
    const battleshipStatusEl = byId("battleship-status");
    const battleshipResult = byId("battleship-result");
    const battleshipResultText = byId("battleship-result-text");
    const battleshipRematchRow = byId("battleship-rematch-row");
    const battleshipRematch = byId("battleship-rematch");

    const code = parseRoomCode(win.location.pathname);
    let state = initialState();
    let board = parseBoard(null);
    let palette = [];
    let guess = [];
    let slots = 4;
    let catalogue = [];
    let uiGameId = "mastermind";
    let gridKey = "";
    let gomokuOptions = { shapes: [], sizes: [], wins: [] };
    let socket = null;
    let retryMs = 0;
    let playUrl = null;

    // ── Sound: a tiny synthesized kit (scripts/game-audio.js); the mute choice persists ──
    const audio = win.FyelanGameAudio ? win.FyelanGameAudio.create(win) : null;
    function playCue(cue) {
      if (audio) audio.play(cue);
    }
    function updateSoundButton() {
      if (!soundBtn) return;
      const on = !(audio && audio.isMuted());
      soundBtn.textContent = t(on ? "room.soundOn" : "room.soundOff");
      soundBtn.setAttribute("aria-pressed", String(on));
    }

    function open(node, visible) {
      if (node) node.hidden = !visible;
    }

    function setText(node, key) {
      if (!node) return;
      node.dataset.i18n = key;
      node.textContent = t(key);
    }

    function setMessage(text) {
      if (!message) return;
      message.textContent = text || "";
      message.dataset.error = text ? "true" : "false";
    }

    function swatch(colourIndex) {
      const colour = palette[colourIndex] || { color: "#8a8f9c", label: String(colourIndex) };
      const node = doc.createElement("span");
      node.className = "swatch";
      node.style.background = colour.color;
      node.title = colour.label;
      node.setAttribute("aria-label", colour.label);
      return node;
    }

    function dot(kind) {
      const node = doc.createElement("span");
      node.className = `dot dot--${kind}`;
      node.setAttribute("aria-label", t(`room.${kind}`));
      return node;
    }

    function renderSlots() {
      if (!slotHost) return;
      slotHost.replaceChildren();
      for (let index = 0; index < slots; index += 1) {
        const slot = doc.createElement("button");
        slot.type = "button";
        slot.className = index < guess.length ? "slot slot--filled" : "slot";
        if (index < guess.length) slot.append(swatch(guess[index]));
        slot.addEventListener("click", () => {
          if (index < guess.length) {
            guess.splice(index, 1);
            renderSlots();
            playCue("pick");
          }
        });
        slotHost.append(slot);
      }
    }

    function renderPalette() {
      if (!paletteHost) return;
      paletteHost.replaceChildren();
      palette.forEach((colour, index) => {
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "palette-button";
        button.style.background = colour.color;
        button.title = colour.label;
        button.setAttribute("aria-label", colour.label);
        button.addEventListener("click", () => {
          if (guess.length >= slots) return;
          guess.push(index);
          renderSlots();
          if (audio) audio.unlock();
          playCue("pick");
        });
        paletteHost.append(button);
      });
    }

    function renderAttempts(playerId) {
      if (!attemptList) return;
      attemptList.replaceChildren();
      const board = playerBoard(state.snapshot, playerId);
      if (!board) return;

      board.attempts.forEach((attempt, index) => {
        const row = doc.createElement("li");
        row.className = "room-attempt";

        const number = doc.createElement("span");
        number.className = "room-attempt-index";
        number.textContent = String(index + 1);

        const colours = doc.createElement("span");
        colours.className = "room-attempt-colours";
        attempt.colors.forEach((colour) => colours.append(swatch(colour)));

        const verdict = doc.createElement("span");
        verdict.className = "room-attempt-dots";
        for (let hit = 0; hit < attempt.exact; hit += 1) verdict.append(dot("exact"));
        for (let near = 0; near < attempt.misplaced; near += 1) verdict.append(dot("misplaced"));
        for (let miss = attempt.exact + attempt.misplaced; miss < slots; miss += 1) verdict.append(dot("miss"));

        row.append(number, colours, verdict);
        attemptList.append(row);
      });
    }

    function renderPlayers() {
      if (!playerList) return;
      playerList.replaceChildren();
      const players = (state.snapshot && state.snapshot.players) || [];

      players.forEach((player) => {
        const row = doc.createElement("li");
        row.className =
          player.presence === "online" ? "room-player" : `room-player room-player--${player.presence}`;

        const name = doc.createElement("span");
        name.className = "room-player-name";
        name.textContent = player.name; // names are data, never markup

        const meta = doc.createElement("span");
        meta.className = "room-player-meta";
        const bits = [`${player.wins}★`];
        if (player.isHost) bits.push(t("room.host"));
        if (player.presence === "disconnected") bits.push(t("room.reconnecting"));
        if (player.presence === "left") bits.push(t("room.presenceLeft"));
        meta.textContent = bits.join(" · ");

        row.append(name, meta);
        playerList.append(row);
      });
    }

    /** The leaderboard card: wins / played / win rate, from the runtime's match history. */
    function renderBoard() {
      if (boardMatches) boardMatches.textContent = `${t("room.boardMatches")}: ${board.matches}`;
      // Normalise the room's rows through the shared scoreboard standard (id / wins / played /
      // winRate) so every game's leaderboard has the same shape a profile page can consume later.
      const standard = win.FyelanScoreboard;
      const rows = standard ? standard.sorted({ players: standard.fromRows(board.players) }) : board.players;
      if (boardEmpty) boardEmpty.hidden = rows.length > 0;
      if (!boardList) return;

      boardList.replaceChildren();
      rows.forEach((row, index) => {
        const item = doc.createElement("li");
        item.className = "room-board-row";

        const rank = doc.createElement("span");
        rank.className = "room-board-rank";
        rank.textContent = String(index + 1);

        const name = doc.createElement("span");
        name.className = "room-player-name";
        name.textContent = row.name; // names are data, never markup

        const stats = doc.createElement("span");
        stats.className = "room-board-stats";
        stats.textContent = `${row.wins}★ · ${row.played} ${t("room.boardPlayed")} · ${formatRate(row.winRate)}`;

        item.append(rank, name, stats);
        boardList.append(item);
      });
    }

    /** Build the grid once per shape; later renders only toggle cell classes. */
    function buildGrid(rows, cols) {
      if (!gomokuGrid) return;
      const key = `${rows}x${cols}`;
      if (gridKey === key && gomokuGrid.childElementCount === rows * cols) return;
      gomokuGrid.style.setProperty("--gomoku-cols", String(cols));
      gomokuGrid.style.setProperty("--gomoku-rows", String(rows));
      gomokuGrid.replaceChildren();
      for (let i = 0; i < rows * cols; i += 1) {
        const cell = doc.createElement("button");
        cell.type = "button";
        cell.className = "room-gomoku-cell";
        cell.dataset.index = String(i);
        cell.setAttribute("role", "gridcell");
        cell.addEventListener("click", () => submitGomoku(i));
        gomokuGrid.append(cell);
      }
      gridKey = key;
    }

    function submitGomoku(index) {
      const match = state.snapshot && state.snapshot.match;
      if (!match || match.phase !== "playing") return;
      if (!match.yourColor || match.turn !== match.yourColor) return;
      if (match.gameId === "connect4") {
        // Connect Four: the clicked cell picks its column; the engine drops the disc.
        const col = index % match.cols;
        send({ t: "guess", move: col });
        return;
      }
      if (match.board[index] !== 0) return;
      send({ t: "guess", move: index });
    }

    function updateGrid(match) {
      if (!gomokuGrid) return;
      const cells = gomokuGrid.children;
      const winSet = new Set(match.winLine || []);
      for (let i = 0; i < cells.length; i += 1) {
        const value = match.board[i];
        const cell = cells[i];
        if (value === -1) {
          // Outside the board shape: nothing can be played here.
          cell.className = "room-gomoku-cell cell-blocked";
          cell.disabled = true;
          continue;
        }
        cell.disabled = false;
        let className = "room-gomoku-cell";
        const stone = match.gameId === "connect4" ? CONNECT4_CLASS[value] : STONE_CLASS[value];
        if (stone) className += ` ${stone}`;
        if (match.lastMove === i) className += " cell-last";
        if (winSet.has(i)) className += " cell-win";
        cell.className = className;
      }
    }

    /** Fill the host's pickers from the catalogue once; the snapshot supplies the current value. */
    function fillGomokuOptions() {
      const shapes = gomokuOptions.shapes.length > 0 ? gomokuOptions.shapes : gomokuOptions.sizes;
      if (gomokuShapeSelect) {
        gomokuShapeSelect.replaceChildren();
        shapes.forEach((shape) => {
          const option = doc.createElement("option");
          option.value = shape.id;
          option.textContent = shape.name || shape.id;
          gomokuShapeSelect.append(option);
        });
      }
      if (gomokuWinSelect) {
        gomokuWinSelect.replaceChildren();
        gomokuOptions.wins.forEach((win) => {
          const option = doc.createElement("option");
          option.value = String(win);
          option.textContent = String(win);
          gomokuWinSelect.append(option);
        });
      }
    }

    /** Show the settings the next match will use, and the host's pickers only between matches. */
    function renderGomokuSettings(snapshot) {
      const config = snapshot.config || {};
      const isConnect4 = Boolean(snapshot && snapshot.gameId === "connect4");
      const shapeKey = isConnect4 ? "size" : "shape";
      const shape = (isConnect4 ? gomokuOptions.sizes : gomokuOptions.shapes).find(
        (entry) => entry.id === config[shapeKey],
      );
      const shapeName = shape ? shape.name || shape.id : config[shapeKey];

      if (gomokuMeta) {
        const bits = [];
        if (config[shapeKey]) {
          bits.push(`${t(isConnect4 ? "room.connect4Size" : "room.gomokuShape")}: ${shapeName}`);
        }
        if (config.win) bits.push(`${t("room.gomokuWinLength")}: ${config.win}`);
        gomokuMeta.textContent = bits.join(" · ");
      }

      const controls = hostControls(snapshot);
      const hasOptions =
        gomokuOptions.shapes.length > 0 || gomokuOptions.sizes.length > 0 || gomokuOptions.wins.length > 0;
      if (gomokuHost) gomokuHost.hidden = !(controls.settings && hasOptions);
      if (gomokuShapeSelect && config[shapeKey]) gomokuShapeSelect.value = config[shapeKey];
      if (gomokuWinSelect && config.win) gomokuWinSelect.value = String(config.win);
      if (gomokuRematchRow) gomokuRematchRow.hidden = !controls.rematch;
    }

    function renderGomoku(snapshot) {
      const match = snapshot.match;
      const isConnect4 = Boolean(snapshot && snapshot.gameId === "connect4");
      open(gomokuGrid, Boolean(match));
      if (match) {
        const { rows, cols } = isConnect4 ? connect4BoardSize(match) : gomokuBoardSize(match);
        buildGrid(rows, cols);
        updateGrid(match);
      }

      const colourKey = match ? (isConnect4 ? connect4ColorKey(match.yourColor) : gomokuColorKey(match.yourColor)) : null;
      if (gomokuColor) {
        gomokuColor.dataset.i18n = colourKey || "";
        gomokuColor.textContent = colourKey ? t(colourKey) : "";
      }

      const status = isConnect4 ? connect4Status(snapshot) : gomokuStatus(snapshot);
      const statusKey = status ? status.key : match ? "" : isConnect4 ? "room.connect4Waiting" : "room.gomokuWaiting";
      if (gomokuTurn) {
        gomokuTurn.dataset.i18n = statusKey;
        gomokuTurn.textContent = statusKey ? t(statusKey) : "";
      }

      if (gomokuResult) {
        const finishedNow = Boolean(match) && match.phase === "finished";
        const won = Boolean(match && match.yourColor) && match.winnerColor === match.yourColor;
        gomokuResult.hidden = !finishedNow;
        gomokuResult.classList.toggle("is-win", finishedNow && won);
        if (finishedNow && status && gomokuResultText) {
          gomokuResultText.dataset.i18n = status.key;
          gomokuResultText.textContent = t(status.key);
        }
      }

      renderGomokuSettings(snapshot);
    }

    // ── Battleship: two 10×10 boards and the shot log ──────────────────────────
    /** Build a square grid of 100 cells once; `onCell` receives the flat index. */
    function buildBattleshipGrid(host, size, onCell) {
      if (!host) return;
      if (host.childElementCount === size * size) return;
      host.style.setProperty("--gomoku-cols", String(size));
      host.style.setProperty("--gomoku-rows", String(size));
      host.replaceChildren();
      for (let i = 0; i < size * size; i += 1) {
        const cell = doc.createElement("button");
        cell.type = "button";
        cell.className = "room-gomoku-cell room-battleship-cell";
        cell.dataset.index = String(i);
        cell.setAttribute("role", "gridcell");
        cell.addEventListener("click", () => onCell(i));
        host.append(cell);
      }
    }

    function submitBattleship(index) {
      const match = state.snapshot && state.snapshot.match;
      if (!match || match.phase !== "playing") return;
      if (!match.yourId || match.turn !== match.yourId) return;
      if (match.shotsByYou && match.shotsByYou[index]) return;
      send({ t: "guess", move: index });
    }

    /** Recolour both boards from the viewer's projection. */
    function updateBattleshipBoards(match) {
      const size = battleshipBoardSize(match);
      const own = match.yourFleet || [];
      const ownCells = new Set();
      for (const ship of own) for (const cell of ship.cells) ownCells.add(cell.r * size + cell.c);

      if (battleshipTargetGrid) {
        const cells = battleshipTargetGrid.children;
        for (let i = 0; i < cells.length; i += 1) {
          const mark = (match.shotsByYou && match.shotsByYou[i]) || "";
          let className = "room-gomoku-cell room-battleship-cell";
          if (mark === "hit") className += " is-hit";
          else if (mark === "miss") className += " is-miss";
          else if (match.phase === "playing" && match.yourId && match.turn === match.yourId) {
            className += " is-live";
          }
          cells[i].className = className;
          cells[i].disabled = match.phase !== "playing";
        }
      }

      if (battleshipOwnGrid) {
        const cells = battleshipOwnGrid.children;
        for (let i = 0; i < cells.length; i += 1) {
          const mark = (match.reports && match.reports[i]) || "";
          let className = "room-gomoku-cell room-battleship-cell";
          if (mark === "hit") className += ownCells.has(i) ? " is-hit" : " is-miss";
          else if (mark === "miss") className += " is-miss";
          else if (ownCells.has(i)) className += " is-ship";
          cells[i].className = className;
          cells[i].disabled = true;
        }
      }
    }

    function renderBattleship(snapshot) {
      const match = snapshot.match;
      const size = battleshipBoardSize(match);
      buildBattleshipGrid(battleshipTargetGrid, size, submitBattleship);
      buildBattleshipGrid(battleshipOwnGrid, size);
      if (match) updateBattleshipBoards(match);

      const status = battleshipStatus(snapshot);
      const statusKey = status ? status.key : match ? "" : "room.battleshipWaiting";
      if (battleshipTurn) {
        battleshipTurn.dataset.i18n = statusKey;
        battleshipTurn.textContent = statusKey ? t(statusKey) : "";
      }
      if (battleshipStatusEl && match) {
        battleshipStatusEl.textContent = `${t("room.battleshipLeft")}: ${match.fleetsLeft ? match.fleetsLeft[match.yourId === "p1" ? "p2" : "p1"] : ""}`;
      }

      if (battleshipResult) {
        const finishedNow = Boolean(match) && match.phase === "finished";
        const won = Boolean(match && match.winner && match.winner === match.yourId);
        battleshipResult.hidden = !finishedNow;
        battleshipResult.classList.toggle("is-win", finishedNow && won);
        if (finishedNow && status && battleshipResultText) {
          battleshipResultText.dataset.i18n = status.key;
          battleshipResultText.textContent = t(status.key);
        }
      }

      if (battleshipRematchRow) battleshipRematchRow.hidden = !hostControls(snapshot).rematch;
    }

    function renderResult() {
      const finish = describeFinish(state.snapshot);
      if (!resultPanel) return;
      resultPanel.hidden = finish === null;
      if (!finish) {
        resultPanel.classList.remove("is-win", "is-loser");
        return;
      }

      const me = state.identity ? state.identity.playerId : null;
      const winnerId = state.snapshot.match && state.snapshot.match.winner;
      const hasWinner = Boolean(winnerId);
      const iWon = Boolean(winnerId && winnerId === me);
      resultPanel.classList.toggle("is-win", hasWinner);
      resultPanel.classList.toggle("is-loser", !hasWinner);

      resultText.replaceChildren();
      if (hasWinner) {
        // The winner sees "You are the winner!"; everyone else sees "<name> is the winner".
        if (iWon) {
          const headline = doc.createElement("span");
          headline.dataset.i18n = "room.youWin";
          headline.textContent = t("room.youWin");
          resultText.append(headline);
        } else {
          const who = doc.createElement("strong");
          who.textContent = finish.name || "";
          const suffix = doc.createElement("span");
          suffix.dataset.i18n = "room.winnerSuffix";
          suffix.textContent = ` ${t("room.winnerSuffix")}`;
          resultText.append(who, suffix);
        }
      } else {
        const sentence = doc.createElement("span");
        sentence.dataset.i18n = finish.key;
        sentence.textContent = t(finish.key);
        resultText.append(sentence);
      }

      revealed.replaceChildren();
      const label = doc.createElement("span");
      label.dataset.i18n = "room.revealed";
      label.textContent = `${t("room.revealed")}: `;
      revealed.append(label);
      const secret = (state.snapshot.match && state.snapshot.match.secret) || [];
      secret.forEach((colour) => revealed.append(swatch(colour)));
    }

    /** Feedback + victory sounds for whatever this frame just carried. Runs once per frame batch. */
    function playFrameSounds(frame, finished) {
      if (!audio || !Array.isArray(frame.events)) return;
      const me = state.identity ? state.identity.playerId : null;
      const snapshot = state.snapshot;
      const match = snapshot && snapshot.match;

      for (const event of frame.events) {
        if (!event || event.type !== "attempt" || event.playerId !== me || !event.attempt) continue;
        const { exact, misplaced } = event.attempt;
        const slots = (match && match.slots) || 4;
        if (exact === slots) playCue("solved");
        else if (exact > 0) playCue("exact");
        else if (misplaced > 0) playCue("misplaced");
        else playCue("miss");
      }

      if (finished && match) {
        let won;
        if (isGridGame(snapshot)) {
          won = Boolean(match.yourColor) && match.winnerColor === match.yourColor;
        } else {
          won = Boolean(match.winner) && match.winner === me;
        }
        playCue(won ? "win" : "lose");
      }
    }

    function render() {
      const playerId = state.identity ? state.identity.playerId : null;
      const snapshot = state.snapshot;
      // The room's game decides the panel, not the running match: a gomoku room between matches
      // has no match yet, and it still owns the board panel (and the host's settings).
      const isGomoku = isGridGame(snapshot);
      const isBattleshipGame = isBattleship(snapshot);
      const isMastermind = !isGomoku && !isBattleshipGame;

      open(gomokuPanel, isGomoku);
      open(battleshipPanel, isBattleshipGame);
      open(mastermindBoard, isMastermind);
      open(mastermindInput, isMastermind);

      if (snapshot) {
        if (isGomoku) {
          renderGomoku(snapshot);
        } else if (isBattleshipGame) {
          renderBattleship(snapshot);
        } else {
          renderAttempts(playerId);
          renderResult();
        }
        renderPlayers();
        renderBoard(); // re-renders the labels too, so a language switch does not leave them behind

        if (isMastermind) {
          const left = attemptsLeft(snapshot, playerId);
          if (attemptsLeftLabel) {
            attemptsLeftLabel.textContent = left === null ? "" : `${t("room.attempts")}: ${left}`;
          }

          const you = snapshot.match && snapshot.match.you;
          const solved = Boolean(you && you.solvedAt);
          const locked = snapshot.phase === "finished" || solved;
          if (submitBtn) submitBtn.disabled = locked;
          if (clearBtn) clearBtn.disabled = locked;

          if (snapshot.phase === "finished") setText(statusLabel, "room.nextRound");
          else if (solved) setText(statusLabel, "room.solvedWaiting");
          else if (playerId) setText(statusLabel, "room.yourGuess");
          else setText(statusLabel, "room.waiting");
        }
      }

      if (state.error) setMessage(state.error.message);
    }

    function send(frame) {
      if (socket && socket.readyState === 1) socket.send(JSON.stringify(frame));
    }

    function scheduleReconnect() {
      retryMs = Math.min(8000, retryMs === 0 ? 500 : retryMs * 2);
      win.setTimeout(connect, retryMs);
    }

    let lastReportedMatch = -1;

    /**
     * Report a finished room match to the signed-in player's profile (D21). Silent when the
     * account API is unreachable or nobody is signed in; a spectator has no colour and is skipped.
     * `matchIndex` de-duplicates, so a re-delivered `match_finished` frame counts once.
     */
    function reportFinishedMatch() {
      if (!win.FyelanProfile) return;
      const snapshot = state.snapshot;
      if (!snapshot || snapshot.phase !== "finished" || !snapshot.match) return;
      const me = state.identity ? state.identity.playerId : null;
      if (!me) return;
      if (snapshot.matchIndex === lastReportedMatch) return;

      const match = snapshot.match;
      let result = "draw";
      if (isGridGame(snapshot)) {
        if (!match.yourColor) return; // watching, not playing
        if (match.winnerColor === 0) result = "draw";
        else result = match.winnerColor === match.yourColor ? "win" : "loss";
      } else {
        result = match.winner ? (match.winner === me ? "win" : "loss") : "draw";
      }

      lastReportedMatch = snapshot.matchIndex;
      win.FyelanProfile.record({ gameId: snapshot.gameId, result, detail: match.finishReason || null });
    }

    function connect() {
      if (!code) return;
      socket = new win.WebSocket(socketUrl(playUrl, code, win.location.origin));

      socket.addEventListener("open", () => {
        retryMs = 0;
        setMessage("");
      });

      socket.addEventListener("message", (event) => {
        let frame = null;
        try {
          frame = JSON.parse(event.data);
        } catch {
          return;
        }

        state = applyFrame(state, frame);

        if (frame.t === "ready" && state.identity) {
          send({ t: "hello", playerId: state.identity.playerId, token: state.identity.token });
        }
        if (frame.t === "welcome") {
          if (state.identity && state.identity.token) saveIdentity(win.localStorage, code, state.identity);
          if (frame.snapshot && frame.snapshot.gameId) {
            uiGameId = frame.snapshot.gameId;
            applyCatalogue();
            renderPalette();
            renderSlots();
          }
          open(panels.join, false);
          open(panels.game, true);
        }
        if (frame.t === "error" && (frame.code === "player_gone" || frame.code === "bad_token")) {
          forgetIdentity(win.localStorage, code);
          state.identity = null;
          open(panels.game, false);
          open(panels.join, true);
        }
        render();

        // Once on arrival, then after every finished match — no polling, no reload (D10).
        const finished =
          Array.isArray(frame.events) &&
          frame.events.some((event) => event && event.type === "match_finished");
        if (frame.t === "welcome" || finished) refreshBoard();
        if (finished) reportFinishedMatch();
        playFrameSounds(frame, finished);
      });

      socket.addEventListener("close", () => {
        state = { ...state, connected: false };
        render();
        scheduleReconnect();
      });
    }

    async function loadConfig() {
      try {
        const response = await win.fetch(apiUrl(null, "/api/play/config", win.location.origin), {
          headers: { accept: "application/json" },
        });
        if (!response.ok) return;
        const config = await response.json();
        playUrl = config.playUrl || null;
      } catch {
        playUrl = null; // same origin is the default, which is what local development uses
      }
    }

    /**
     * The board is fetched, never carried in the state frame: the snapshot is sent on every change,
     * while the history only changes when a match ends. A failed fetch keeps the last board on
     * screen — the game must not depend on the leaderboard being reachable.
     */
    async function refreshBoard() {
      if (!code) return;
      try {
        const response = await win.fetch(boardUrl(playUrl, code, win.location.origin), {
          headers: { accept: "application/json" },
        });
        if (!response.ok) return;
        board = parseBoard(await response.json());
      } catch {
        return;
      }
      renderBoard();
    }

    /**
     * Title the room for the game it is about: the page defaults to Code Breaker, so a
     * `battleship` room created from `/r?game=battleship` would otherwise still say "Code Breaker"
     * until the first match arrives. The heading and lead swap their `data-i18n` keys, so a
     * language switch afterwards keeps translating them.
     */
    function showGameHeading(gameId) {
      if (!gameId) return;
      const keys = gameHeadingKeys(gameId);
      if (roomHeading) {
        roomHeading.dataset.i18n = keys.heading;
        roomHeading.textContent = t(keys.heading);
      }
      if (roomLead) {
        roomLead.dataset.i18n = keys.lead;
        roomLead.textContent = t(keys.lead);
      }
    }

    /** Pick the palette/slots for whichever game this room is playing. */
    function applyCatalogue() {
      const game = catalogue.find((entry) => entry.id === uiGameId) || catalogue[0];
      if (!game) return;
      showGameHeading(game.id);
      slots = (game.config && game.config.slots) || slots;
      palette = (game.ui && game.ui.palette) || [];
      // Optional engine hook: the shape/size and win-length choices a host may pick from.
      const options = game.options || {};
      gomokuOptions = {
        shapes: Array.isArray(options.shapes) ? options.shapes : [],
        sizes: Array.isArray(options.sizes) ? options.sizes : [],
        wins: Array.isArray(options.wins) ? options.wins : [],
      };
      fillGomokuOptions();
    }

    /**
     * `GET /rooms/<code>` → the room's `gameId` (or null). Used to title the join panel for a
     * shared link that has no `?game=`; any error is swallowed so the page still loads with the
     * default heading.
     */
    async function loadRoomGame(roomCode) {
      try {
        const response = await win.fetch(apiUrl(playUrl, `/rooms/${roomCode}`, win.location.origin), {
          headers: { accept: "application/json" },
        });
        if (!response.ok) return null;
        const body = await response.json();
        return body && typeof body.gameId === "string" ? body.gameId : null;
      } catch {
        return null;
      }
    }

    async function loadCatalogue() {
      try {
        const response = await win.fetch(apiUrl(playUrl, "/catalogue", win.location.origin));
        if (!response.ok) return;
        const body = await response.json();
        catalogue = body.games || [];
      } catch {
        catalogue = []; // the board still renders, just without colours
      }
      applyCatalogue();
    }

    async function boot() {
      if (codeLabel) codeLabel.textContent = code || "";
      await loadConfig();

      // `/r?game=battleship` names the game the room is for; `/r` alone keeps the default game.
      const requestedGame = parseRoomGame(win.location.search);

      if (!code) {
        showGameHeading(requestedGame || "mastermind");
        open(panels.create, true);

        // Join a room by its code: the same 5-char code a shared link carries.
        const codeForm = byId("code-form");
        const codeInput = byId("room-code-input");
        if (codeForm) {
          codeForm.addEventListener("submit", (event) => {
            event.preventDefault();
            const codeValue = normaliseRoomCode(codeInput ? codeInput.value : "");
            if (!codeValue) {
              setMessage(t("room.codeInvalid"));
              return;
            }
            win.location.href = `/r/${codeValue}${requestedGame ? `?game=${encodeURIComponent(requestedGame)}` : ""}`;
          });
        }

        const createButton = byId("create-room");
        if (!createButton) return;
        createButton.addEventListener("click", async () => {
          createButton.disabled = true;
          try {
            const response = await win.fetch(apiUrl(playUrl, "/rooms", win.location.origin), {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(requestedGame ? { gameId: requestedGame } : {}),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const created = await response.json();
            // Carry the game through the redirect too: the room page still titles itself from
            // the runtime's snapshot, but this way the first paint is right even if that fetch fails.
            const suffix = requestedGame ? `?game=${encodeURIComponent(requestedGame)}` : "";
            win.location.href = `/r/${created.code}${suffix}`;
          } catch (error) {
            createButton.disabled = false;
            setMessage(error.message);
          }
        });
        return;
      }

      // A room link carries no game id, so ask the runtime which game this room is for before
      // the socket is up — the join panel would otherwise still say "Code Breaker". The room's
      // own gameId wins over any `?game=` left on the URL by a create/join redirect.
      const roomGame = await loadRoomGame(code);
      if (roomGame) uiGameId = roomGame;
      else if (requestedGame) uiGameId = requestedGame;
      showGameHeading(uiGameId);

      await loadCatalogue();
      renderPalette();
      renderSlots();
      renderBoard();

      state.identity = readIdentity(win.localStorage, code);
      open(panels.join, state.identity === null);
      open(panels.game, state.identity !== null);

      const form = byId("join-form");
      const nameInput = byId("player-name");
      if (form) {
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          send({ t: "join", name: nameInput ? nameInput.value : "" });
        });
      }

      if (submitBtn) {
        submitBtn.addEventListener("click", () => {
          if (submitBtn.disabled) return;
          if (!guessReady(guess, slots)) {
            setMessage(t("room.guessIncomplete"));
            return;
          }
          if (audio) audio.unlock();
          playCue("submit");
          send({ t: "guess", move: guess.slice() });
          guess = [];
          renderSlots();
          setMessage("");
        });
      }

      if (clearBtn) {
        clearBtn.addEventListener("click", () => {
          guess = [];
          renderSlots();
        });
      }

      // Host-only, and only while no match runs: the server refuses anything else with an error.
      if (gomokuApply) {
        gomokuApply.addEventListener("click", () => {
          const config = {};
          const isConnect4 = Boolean(state.snapshot && state.snapshot.gameId === "connect4");
          if (gomokuShapeSelect && gomokuShapeSelect.value) {
            config[isConnect4 ? "size" : "shape"] = gomokuShapeSelect.value;
          }
          if (gomokuWinSelect && gomokuWinSelect.value) config.win = Number(gomokuWinSelect.value);
          send({ t: "settings", config });
          setMessage("");
        });
      }

      if (gomokuRematch) {
        gomokuRematch.addEventListener("click", () => {
          if (audio) audio.unlock();
          playCue("pick");
          send({ t: "rematch" });
          setMessage("");
        });
      }

      if (battleshipRematch) {
        battleshipRematch.addEventListener("click", () => {
          if (audio) audio.unlock();
          playCue("pick");
          send({ t: "rematch" });
          setMessage("");
        });
      }

      if (soundBtn) {
        updateSoundButton();
        soundBtn.addEventListener("click", () => {
          if (audio) {
            audio.toggle();
            if (!audio.isMuted()) {
              audio.unlock();
              audio.play("pick");
            }
          }
          updateSoundButton();
        });
      }

      connect();
    }

    boot();
    return { getState: () => state };
  }

  return {
    STORAGE_PREFIX,
    parseRoomCode,
    parseRoomGame,
    normaliseRoomCode,
    gameHeadingKeys,
    storageKey,
    readIdentity,
    saveIdentity,
    forgetIdentity,
    baseUrl,
    apiUrl,
    socketUrl,
    boardUrl,
    playerBoard,
    attemptsLeft,
    parseBoard,
    formatRate,
    guessReady,
    applyFrame,
    initialState,
    describeFinish,
    gomokuStatus,
    gomokuColorKey,
    gomokuBoardSize,
    connect4Status,
    connect4ColorKey,
    connect4BoardSize,
    battleshipStatus,
    battleshipBoardSize,
    isGridGame,
    isBattleship,
    hostControls,
    mount,
  };
});

if (typeof window !== "undefined" && window.FyelanRoom && window.FyelanRoom.mount) {
  window.FyelanRoom.mount(document, window);
}

