/**
 * Electron-оболочка: нативное окно, IPC и жизненный цикл присутствия.
 * Вся бизнес-логика — в src/service.js, здесь только окно и мост к нему.
 */
import { app, BrowserWindow, ipcMain, safeStorage, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_PATH, DATA_DIR, DEFAULTS, loadConfig, saveConfig, validateConfig } from "../src/config.js";
import { PresenceService } from "../src/service.js";
import { DiscordAssets } from "../src/discord-assets.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const screenshotArg = process.argv.find((a) => a.startsWith("--screenshot="));
const tabArg = process.argv.find((a) => a.startsWith("--tab="));
const screenshotPath = screenshotArg ? screenshotArg.split("=")[1] : null;
const startTab = tabArg ? tabArg.split("=")[1] : "overview";

let win = null;
let service = null;
let config = null;
let assetProbe = null;

/** Папка с картинками для Discord: в сборке вынесена рядом с resources. */
function packDir() {
  if (!app.isPackaged) {
    // Готовые к загрузке квадраты важнее исходников.
    const upload = path.join(ROOT, "assets", "discord-upload");
    if (fs.existsSync(upload)) return upload;
    return path.join(ROOT, "assets", "discord");
  }
  return path.join(process.resourcesPath, "assets-discord");
}

const codec = {
  // Токен лежит в профиле пользователя обычным JSON: файл читают и окно, и консоль.
  // DPAPI здесь ничего не даёт (расшифровать может любой процесс этого же пользователя),
  // зато ломает консольный режим — так что не шифруем.
  encode(text) {
    return `plain:${text}`;
  },
  decode(text) {
    try {
      if (text.startsWith("enc:")) {
        // Наследство ранних сборок: расшифровываем и живём дальше.
        return safeStorage.decryptString(Buffer.from(text.slice(4), "base64"));
      }
      if (text.startsWith("plain:")) return text.slice(6);
    } catch {
      return "";
    }
    return text;
  },
};

function readConfig() {
  if (!config) {
    try {
      config = loadConfig({ tolerateMissing: true });
    } catch {
      config = { ...DEFAULTS };
    }
  }
  return config;
}

function publicConfig() {
  const c = readConfig();
  return {
    discordClientId: c.discordClientId,
    bungieApiKey: c.bungieApiKey,
    bungieName: c.bungieName,
    oauth: c.oauth,
    language: c.language,
    updateIntervalSec: c.updateIntervalSec,
    showWhenOffline: c.showWhenOffline,
    offlineDetails: c.offlineDetails,
    offlineState: c.offlineState,
    buttons: c.buttons,
    autoStart: c.autoStart,
    profileUrl: c.profileUrl,
  };
}

function createService() {
  if (service) {
    service.removeAllListeners();
  }
  service = new PresenceService(readConfig(), { codec });
  service.on("state", (state) => {
    console.log(`[state] ${state.phase} running=${state.running} snapshot=${state.snapshot?.status ?? "—"} error=${state.error ?? "—"}`);
    send("state", state);
  });
  service.on("log", (message) => {
    console.log("[log]", message);
    send("log", message);
  });
  return service;
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 790,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: "#0a0c11",
    autoHideMenuBar: true,
    title: "Destiny 2 · Rich Presence",
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#0a0c11", symbolColor: "#9aa2b4", height: 46 },
    icon: path.join(__dirname, "assets", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  win.setMenuBarVisibility(false);

  const query = new URLSearchParams({ tab: startTab });
  win.loadFile(path.join(__dirname, "renderer", "index.html"), { search: query.toString() });

  win.once("ready-to-show", () => {
    win.show();
    if (screenshotPath) setTimeout(() => captureAndQuit(screenshotPath), 7000);
  });

  if (process.env.D2RP_PREVIEW === "1") {
    setTimeout(() => {
      send("state", {
        running: true,
        rpcReady: true,
        membership: { displayName: "Guardian#1234" },
        apiCalls: 41,
        nextUpdateAt: Date.now() + 18000,
        auth: { configured: true, linked: true },
        snapshot: {
          status: "activity",
          guardian: { light: 2020, className: "Охотник" },
          subclass: { name: "Призматический охотник" },
          activity: { name: "Королевская падаль", typeName: "Рейд" },
        },
        presence: {
          details: "Королевская падаль",
          state: "Призматический охотник · Свет 2020",
          startTimestamp: Date.now() - 42 * 60 * 1000 - 17000,
          assets: {
            largeImageKey: "https://cdn.cloudflare.steamstatic.com/steam/apps/1085660/header.jpg",
          },
          buttons: [
            { label: "Bungie.net", url: "https://www.bungie.net" },
            { label: "Destiny 2 в Steam", url: "https://store.steampowered.com" },
          ],
        },
      });
    }, 500);
  }

  win.webContents.on("console-message", (...args) => {
    const details = args[1];
    if (details && typeof details === "object" && "message" in details) {
      console.log(`[renderer:${details.level}]`, details.message);
    } else {
      console.log("[renderer]", args[2]);
    }
  });
  win.webContents.on("did-fail-load", (_e, code, description, url) => {
    console.log("[load-failed]", code, description, url);
  });
  win.webContents.on("preload-error", (_e, preloadPath, error) => {
    console.log("[preload-error]", preloadPath, error?.message);
  });

  if (process.argv.includes("--selftest")) {
    win.webContents.once("did-finish-load", async () => {
      await new Promise((r) => setTimeout(r, 400));
      try {
        const code = fs.readFileSync(path.join(__dirname, "selftest.js"), "utf8");
        const results = await win.webContents.executeJavaScript(code);
        for (const row of results) console.log(`${row.ok ? "OK  " : "FAIL"} ${row.name}${row.detail ? ` — ${row.detail}` : ""}`);
        const failed = results.filter((r) => !r.ok).length;
        console.log(`\nGUI: ${results.length - failed}/${results.length} проверок пройдено`);
        process.exitCode = failed ? 1 : 0;
      } catch (error) {
        console.log("selftest error:", error.message);
        process.exitCode = 1;
      } finally {
        await service?.stop();
        app.exit(process.exitCode ?? 0);
      }
    });
  }

  win.on("closed", () => {
    win = null;
  });
}

async function captureAndQuit(target) {
  const image = await win.webContents.capturePage();
  fs.writeFileSync(target, image.toPNG());
  console.log(`screenshot saved: ${target}`);
  setTimeout(() => app.quit(), 300);
}

function registerIpc() {
  ipcMain.handle("config:get", () => ({ config: publicConfig(), paths: { config: CONFIG_PATH, data: DATA_DIR } }));

  ipcMain.handle("config:save", async (_event, patch) => {
    try {
      const current = readConfig();
      const next = {
        ...current,
        ...pick(patch, [
          "discordClientId",
          "bungieApiKey",
          "bungieName",
          "language",
          "offlineDetails",
          "offlineState",
          "profileUrl",
        ]),
        oauth: { ...current.oauth, ...(patch.oauth ?? {}) },
        updateIntervalSec: Number(patch.updateIntervalSec ?? current.updateIntervalSec) || 25,
        showWhenOffline: patch.showWhenOffline !== false,
        buttons: patch.buttons !== false,
        autoStart: patch.autoStart !== false,
      };
      validateConfig(next);
      config = next;
      saveConfig(config);

      const wasRunning = Boolean(service?.state?.running);
      if (wasRunning) {
        await service.stop();
        createService();
        await service.start();
      } else if (service) {
        createService();
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle("presence:start", async () => {
    try {
      if (!service) createService();
      await service.start();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle("presence:stop", async () => {
    try {
      await service?.stop();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle("presence:state", () => service?.getState() ?? null);

  ipcMain.handle("discord:test", async () => {
    try {
      if (!service) createService();
      return await service.testDiscord();
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle("auth:login", async () => {
    try {
      if (!service) createService();
      await service.login({ openBrowser: (url) => shell.openExternal(url) });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle("auth:code", async (_event, code) => {
    try {
      if (!service) createService();
      await service.loginWithCode(code);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle("auth:logout", async () => {
    await service?.logout();
    return { ok: true };
  });

  ipcMain.handle("app:open-external", async (_event, url) => {
    if (/^https:\/\//i.test(String(url))) await shell.openExternal(url);
    return { ok: true };
  });

  ipcMain.handle("app:open-data", async () => {
    await shell.openPath(DATA_DIR);
    return { ok: true };
  });

  ipcMain.handle("assets:status", async () => {
    const cfg = readConfig();
    if (!assetProbe || assetProbe.clientId !== cfg.discordClientId) {
      assetProbe = new DiscordAssets(cfg.discordClientId);
    }
    await assetProbe.refresh({ force: true });
    return {
      loaded: assetProbe.loaded,
      total: assetProbe.total,
      known: assetProbe.known,
      dir: packDir(),
      clientId: cfg.discordClientId,
    };
  });

  ipcMain.handle("assets:open-folder", async () => {
    const dir = packDir();
    const result = await shell.openPath(dir);
    return { ok: !result, error: result || undefined, dir };
  });

  ipcMain.handle("assets:portal", async () => {
    const cfg = readConfig();
    await shell.openExternal(
      `https://discord.com/developers/applications/${cfg.discordClientId}/rich-presence/assets`,
    );
    return { ok: true };
  });
}

app.whenReady().then(async () => {
  app.setAppUserModelId("com.destiny2.richpresence");

  // Второй экземпляр ломал бы RPC и занимал порт OAuth-callback.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  migrateStoredToken();
  registerIpc();
  createWindow();

  const cfg = readConfig();
  const hasToken = fs.existsSync(path.join(DATA_DIR, "auth.json"));
  const readyToRun = Boolean(cfg.bungieApiKey) && Boolean(cfg.bungieName || hasToken);
  if (cfg.autoStart !== false && readyToRun && !process.argv.includes("--selftest")) {
    setTimeout(() => {
      createService()
        .start()
        .catch((error) => send("log", error.message));
    }, 600);
  }
});

app.on("window-all-closed", async () => {
  try {
    await service?.stop();
  } finally {
    app.quit();
  }
});

app.on("before-quit", async () => {
  try {
    await service?.stop();
  } catch {
    /* выходим */
  }
});

/** Токен из ранних сборок был зашифрован DPAPI — пересохраняем в общий формат. */
function migrateStoredToken() {
  const file = path.join(DATA_DIR, "auth.json");
  try {
    const raw = fs.readFileSync(file, "utf8");
    if (!raw.startsWith("enc:")) return;
    const plain = codec.decode(raw);
    if (plain) fs.writeFileSync(file, codec.encode(plain), "utf8");
  } catch {
    /* файла нет или он битый — не критично */
  }
}

function pick(object, keys) {
  const out = {};
  for (const key of keys) if (object?.[key] !== undefined) out[key] = object[key];
  return out;
}
