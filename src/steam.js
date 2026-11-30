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
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { isDestinyRunning } from "./game.js";

const require = createRequire(import.meta.url);
const APP_ID = 1085660;
const RETRY_MS = 15_000;
const GAME_CHECK_MS = 3000;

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

export class SteamLink {
  constructor({ log = () => {} } = {}) {
    this.log = log;
    this.ready = false;
    this.failed = false;
    this.nextTry = 0;
    this.api = null;
    this.url = null;
    this.lastError = "";
    this.gameCheckedAt = 0;
    this.gameRunning = false;
  }

  #gameRunning() {
    if (Date.now() - this.gameCheckedAt < GAME_CHECK_MS) return this.gameRunning;
    this.gameCheckedAt = Date.now();
    this.gameRunning = destinyRunning();
    return this.gameRunning;
  }

  #shutdown(message) {
    if (!this.ready) return;
    try {
      this.api.shutdown?.();
    } catch {
      /* Steam уже мог выгрузиться */
    }
    this.ready = false;
    this.api = null;
    this.url = null;
    this.nextTry = 0;
    this.failed = false;
    this.lastError = "";
    if (message) this.log(message);
  }

  #missing(message) {
    if (this.lastError === message) return;
    this.lastError = message;
    this.log(message);
  }

  #load() {
    if (this.ready) return true;
    if (process.platform !== "win32") return false;
    if (Date.now() < this.nextTry) return false;
    this.nextTry = Date.now() + RETRY_MS;

    const dll = findSteamApi();
    if (!dll) {
      this.#missing("Steam: Destiny 2 не найдена — кнопка «Присоединиться» недоступна.");
      return false;
    }

    try {
      // Без steam_appid.txt: Steam читает идентификатор из окружения.
      process.env.SteamAppId = String(APP_ID);
      process.env.SteamGameId = String(APP_ID);

      const koffi = require("koffi");
      const lib = koffi.load(dll);
      const init = lib.func("bool SteamAPI_InitSafe()");
      const user = lib.func("void *SteamAPI_SteamUser_v023()");
      const friends = lib.func("void *SteamAPI_SteamFriends_v017()");

      if (!init()) throw new Error("Steam не запущен или недоступен");

      this.api = {
        user,
        steamId: lib.func("uint64 SteamAPI_ISteamUser_GetSteamID(void *self)"),
        friends,
        richPresence: lib.func(
          "const char *SteamAPI_ISteamFriends_GetFriendRichPresence(void *self, uint64 steamID, const char *key)",
        ),
        runCallbacks: (() => {
          try {
            return lib.func("void SteamAPI_RunCallbacks()");
          } catch {
            return null;
          }
        })(),
        shutdown: (() => {
          try {
            return lib.func("void SteamAPI_Shutdown()");
          } catch {
            return null;
          }
        })(),
      };
      this.ready = true;
      this.failed = false;
      this.log("Steam: кнопка «Присоединиться» готова.");
      return true;
    } catch (error) {
      this.failed = true;
      this.#missing(`Steam: не удалось подключиться (${error.message}).`);
      return false;
    }
  }

  /** Возвращает steam://-ссылку для текущего отряда или null. */
  joinUrl() {
    // Steam API трогаем только пока игра действительно запущена через Steam.
    if (!this.#gameRunning()) {
      this.#shutdown("Steam: Destiny 2 закрыта — Steam API выключен.");
      return null;
    }
    if (!this.#load()) return null;
    try {
      this.api.runCallbacks?.();
      const user = this.api.user();
      const steamId = this.api.steamId(user);
      const connect = this.api.richPresence(this.api.friends(), steamId, "connect");
      if (!connect) {
        this.url = null;
        return null;
      }
      this.url = `steam://rungame/${APP_ID}/${steamId}/${pathEscape(connect)}`;
      return this.url;
    } catch (error) {
      this.#missing(`Steam: ошибка чтения ссылки (${error.message}).`);
      return null;
    }
  }

  stop() {
    this.#shutdown("Steam: присутствие остановлено — Steam API выключен.");
    this.url = null;
  }
}

/** Как url.PathEscape в Go: слэш экранируется, двоеточие остаётся. */
function pathEscape(value) {
  return encodeURIComponent(value).replace(/%3A/gi, ":").replace(/%2F/gi, "%2F");
}
