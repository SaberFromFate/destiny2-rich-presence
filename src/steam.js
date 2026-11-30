/**
 * Ссылка «Присоединиться» через Steam.
 *
 * Destiny 2 публикует в Steam rich presence ключ `connect` с кодом текущего
 * отряда. Ссылка `steam://rungame/1085660/<steamid>/<connect>` открывает игру
 * и подключает к отряду у любого, у кого есть Destiny 2 в Steam — самому
 * приложению у него быть не нужно.
 *
 * Steam API читаем из steam_api64.dll, который уже лежит в установленной игре,
 * поэтому ничего не распространяем вместе с приложением.
 *
 * Важно: SteamAPI_Shutdown() НЕ снимает признак «игра запущена» — Steam
 * сбрасывает его только при завершении процесса, который вызвал
 * SteamAPI_InitSafe(). Поэтому API живёт в отдельном процессе-зонде:
 *  - пока Destiny 2 запущена, зонд работает и отдаёт `connect`;
 *  - игра закрылась — зонд убивается, и Steam сразу забывает про Destiny 2.
 * В основном процессе (Electron в трее) Steam API не инициализируем никогда,
 * иначе Steam считал бы игру запущенной, пока приложение висит в трее.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { isDestinyRunning } from "./game.js";

const require = createRequire(import.meta.url);
const APP_ID = 1085660;
const GAME_CHECK_MS = 3000;
const RETRY_MS = 15_000;
const HANDSHAKE_MS = 15_000;
const POLL_MS = 3000;
/**
 * Пустой статус Steam — игрок ещё не в мире (выбор стража, логин, загрузка).
 * Первый ответ после init бывает пустым из-за кэша Steam, поэтому пустому
 * статусу верим только если он держится дольше нескольких опросов.
 */
const BLANK_GRACE_MS = 4000;

const PROBE_SOURCE = `// Сгенерировано Destiny 2 Rich Presence. Процесс-зонд Steam API.
const koffi = require(process.env.D2RP_KOFFI);
const lib = koffi.load(process.env.D2RP_STEAM_DLL);
process.env.SteamAppId = "1085660";
process.env.SteamGameId = "1085660";
function send(data) {
  process.stdout.write(JSON.stringify(data) + "\\n");
}
try {
  const init = lib.func("bool SteamAPI_InitSafe()");
  if (!init()) throw new Error("Steam не запущен или недоступен");
  const user = lib.func("void *SteamAPI_SteamUser_v023()")();
  const steamId = lib.func("uint64 SteamAPI_ISteamUser_GetSteamID(void *self)")(user);
  const friends = lib.func("void *SteamAPI_SteamFriends_v017()")();
  const presence = lib.func(
    "const char *SteamAPI_ISteamFriends_GetFriendRichPresence(void *self, uint64 steamID, const char *key)",
  );
  const runCallbacks = lib.func("void SteamAPI_RunCallbacks()");
  const report = () => {
    send({
      steamId: String(steamId),
      connect: presence(friends, steamId, "connect") || "",
      display: presence(friends, steamId, "steam_display") || "",
      status: presence(friends, steamId, "status") || "",
      groupSize: presence(friends, steamId, "steam_player_group_size") || "",
    });
  };
  report();
  setInterval(() => {
    try {
      runCallbacks();
    } catch {
      /* колбэки не критичны */
    }
    report();
  }, ${POLL_MS});
} catch (error) {
  send({ error: String((error && error.message) || error) });
  process.exit(1);
}
`;

/**
 * Игра запущена именно через Steam. Проверяем и флаг Steam, и процесс:
 * без этого SteamAPI_Init заставил бы Steam считать Destiny 2 запущенной
 * даже при закрытой игре.
 */
function destinyRunning() {
  if (process.platform !== "win32") return false;
  if (!isDestinyRunning()) return false;
  try {
    // Steam выставляет Running=1 только для запущенной Steam-версии игры.
    // Для Epic-версии флаг останется 0 — Steam API не трогаем.
    const out = execFileSync(
      "reg",
      ["query", `HKCU\\Software\\Valve\\Steam\\Apps\\${APP_ID}`, "/v", "Running"],
      { encoding: "utf8", windowsHide: true },
    );
    return /Running\s+REG_DWORD\s+0x1/i.test(out);
  } catch {
    return false;
  }
}

function candidateSteamRoots() {
  const roots = new Set();
  try {
    const out = execFileSync("reg", ["query", "HKCU\\Software\\Valve\\Steam", "/v", "SteamPath"], {
      encoding: "utf8",
      windowsHide: true,
    });
    const match = out.match(/SteamPath\s+REG_SZ\s+(.+)/i);
    if (match) roots.add(match[1].trim());
  } catch {
    /* Steam может быть установлен без записи в реестре */
  }
  for (const base of [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]) {
    if (base) roots.add(path.join(base, "Steam"));
  }
  return [...roots].filter((root) => fs.existsSync(root));
}

function libraryFolders(steamRoot) {
  const libraries = new Set([steamRoot]);
  const vdf = path.join(steamRoot, "steamapps", "libraryfolders.vdf");
  try {
    const text = fs.readFileSync(vdf, "utf8");
    for (const match of text.matchAll(/"path"\s+"([^"]+)"/gi)) {
      libraries.add(match[1].replace(/\\\\/g, "\\"));
    }
  } catch {
    /* одна библиотека — тоже нормально */
  }
  return [...libraries];
}

function findSteamApi() {
  for (const steamRoot of candidateSteamRoots()) {
    for (const library of libraryFolders(steamRoot)) {
      const common = path.join(library, "steamapps", "common");
      const candidates = ["Destiny 2"];
      try {
        const acf = fs.readFileSync(
          path.join(library, "steamapps", `appmanifest_${APP_ID}.acf`),
          "utf8",
        );
        const dir = acf.match(/"installdir"\s+"([^"]+)"/i);
        if (dir) candidates.unshift(dir[1]);
      } catch {
        /* манифеста может не быть */
      }
      for (const folder of candidates) {
        const dll = path.join(common, folder, "bin", "x64", "steam_api64.dll");
        if (fs.existsSync(dll)) return dll;
      }
    }
  }
  return null;
}

/** Путь к koffi снаружи asar — зонд запускается отдельным процессом. */
function resolveKoffi() {
  const file = require.resolve("koffi");
  // В сборке koffi лежит в app.asar.unpacked: дочерний процесс не умеет
  // читать обычный asar, поэтому всегда предпочитаем распакованный путь.
  const unpacked = file.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  if (unpacked !== file && fs.existsSync(unpacked)) return unpacked;
  return file;
}

function ensureProbeScript() {
  const dir = path.join(os.tmpdir(), "destiny2-rp");
  const file = path.join(dir, "steam-probe.cjs");
  try {
    fs.mkdirSync(dir, { recursive: true });
    let current = "";
    try {
      current = fs.readFileSync(file, "utf8");
    } catch {
      /* файла ещё нет */
    }
    if (current !== PROBE_SOURCE) fs.writeFileSync(file, PROBE_SOURCE, "utf8");
    return file;
  } catch {
    return null;
  }
}

export class SteamLink {
  constructor({ log = () => {} } = {}) {
    this.log = log;
    this.url = null;
    this.steamId = null;
    this.display = "";
    this.groupSize = 0;
    this.firstBlankAt = 0;
    this.seenInWorld = false;
    this.child = null;
    this.ready = false;
    this.nextTry = 0;
    this.handshakeTimer = null;
    this.lastError = "";
    this.gameCheckedAt = 0;
    this.gameRunning = false;
  }

  /**
   * Состояние игрока по данным Steam:
   * - inWorld — игра уже пустила стража в мир (орбита или активность);
   * - blankConfirmed — пустой статус держится достаточно долго, значит игрок
   *   на выборе персонажа / логине / загрузке;
   * - groupSize — размер группы, который пишет игра (0, если данных нет).
   */
  state() {
    const ready = this.ready;
    const inWorld = ready && this.display.trim() !== "";
    const blankConfirmed =
      ready && !inWorld && this.firstBlankAt > 0 && Date.now() - this.firstBlankAt >= BLANK_GRACE_MS;
    return {
      ready,
      inWorld,
      blankConfirmed,
      seenInWorld: this.seenInWorld,
      display: this.display,
      groupSize: this.groupSize,
    };
  }

  #gameRunning() {
    if (Date.now() - this.gameCheckedAt < GAME_CHECK_MS) return this.gameRunning;
    this.gameCheckedAt = Date.now();
    this.gameRunning = destinyRunning();
    return this.gameRunning;
  }

  #missing(message) {
    if (this.lastError === message) return;
    this.lastError = message;
    this.log(message);
  }

  #clearTimer() {
    clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }

  /** Запускает процесс-зонд, живущий пока запущена игра. */
  #startProbe() {
    if (this.child || process.platform !== "win32") return;
    if (Date.now() < this.nextTry) return;
    this.nextTry = Date.now() + RETRY_MS;

    const dll = findSteamApi();
    if (!dll) {
      this.#missing("Steam: Destiny 2 не найдена — кнопка «Присоединиться» недоступна.");
      return;
    }
    const script = ensureProbeScript();
    if (!script) {
      this.#missing("Steam: не удалось подготовить зонд.");
      return;
    }

    let koffi;
    try {
      koffi = resolveKoffi();
    } catch {
      this.#missing("Steam: модуль koffi не найден.");
      return;
    }

    let child;
    try {
      child = spawn(process.execPath, [script], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          D2RP_KOFFI: koffi,
          D2RP_STEAM_DLL: dll,
        },
      });
    } catch (error) {
      this.#missing(`Steam: не удалось запустить зонд (${error.message}).`);
      return;
    }

    this.child = child;
    this.ready = false;
    this.seenInWorld = false;
    this.display = "";
    this.firstBlankAt = 0;
    this.#clearTimer();
    this.handshakeTimer = setTimeout(() => {
      // Процесс молчит — Steam мог не ответить; убиваем, чтобы не держать флаг.
      if (!this.ready) this.#kill("Steam: зонд не ответил — Steam API выключен.");
    }, HANDSHAKE_MS);
    this.handshakeTimer.unref?.();

    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) this.#onLine(line);
      }
    });
    child.on("error", (error) => {
      this.#missing(`Steam: ошибка зонда (${error.message}).`);
    });
    child.on("exit", () => {
      if (this.child === child) {
        this.child = null;
        this.ready = false;
        this.url = null;
        this.#clearTimer();
      }
    });
  }

  #onLine(line) {
    let data;
    try {
      data = JSON.parse(line);
    } catch {
      return;
    }
    if (data.error) {
      this.#missing(`Steam: не удалось подключиться (${data.error}).`);
      this.#kill();
      return;
    }
    this.ready = true;
    this.#clearTimer();
    this.steamId = data.steamId;
    this.display = String(data.display || data.status || "");
    this.groupSize = Number(data.groupSize) || 0;
    if (this.display.trim() === "") {
      // Игрок ещё не в мире; connect с прошлой сессии недействителен.
      if (!this.firstBlankAt) this.firstBlankAt = Date.now();
      this.url = null;
    } else {
      this.firstBlankAt = 0;
      this.seenInWorld = true;
      this.url = data.connect
        ? `steam://rungame/${APP_ID}/${data.steamId}/${pathEscape(data.connect)}`
        : null;
    }
    this.lastError = "";
  }

  #kill(message) {
    this.#clearTimer();
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        /* процесс мог уже выйти */
      }
    }
    this.child = null;
    this.ready = false;
    this.url = null;
    this.steamId = null;
    this.display = "";
    this.groupSize = 0;
    this.firstBlankAt = 0;
    this.seenInWorld = false;
    if (message) this.log(message);
  }

  /**
   * Тик опроса Steam. Запускает/останавливает зонд по факту запуска игры.
   * Вызывается каждый тик, даже если кнопка «Присоединиться» выключена:
   * пустой статус Steam нужен, чтобы понимать, что игрок на выборе персонажа.
   */
  poll() {
    if (!this.#gameRunning()) {
      if (this.child || this.ready) {
        this.#kill("Steam: Destiny 2 закрыта — Steam API выключен.");
      }
      this.nextTry = 0;
      return this.state();
    }
    this.#startProbe();
    return this.state();
  }

  /** Возвращает steam://-ссылку для текущего отряда или null. */
  joinUrl() {
    // Кнопка имеет смысл только когда страж уже в мире: на выборе персонажа
    // Steam держит старый connect с прошлой сессии.
    if (!this.state().inWorld) return null;
    return this.url;
  }

  stop() {
    this.#kill();
    this.nextTry = 0;
    this.steamId = null;
  }
}

/** Как url.PathEscape в Go: слэш экранируется, двоеточие остаётся. */
function pathEscape(value) {
  return encodeURIComponent(value).replace(/%3A/gi, ":").replace(/%2F/gi, "%2F");
}
