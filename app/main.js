/**
 * Electron-оболочка: нативное окно, IPC и жизненный цикл присутствия.
 * Вся бизнес-логика — в src/service.js, здесь только окно и мост к нему.
 */
import { app, BrowserWindow, ipcMain, Menu, nativeImage, net, safeStorage, shell, Tray } from "electron";
import electronUpdater from "electron-updater";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_PATH, DATA_DIR, DEFAULTS, loadConfig, saveConfig, validateConfig } from "../src/config.js";
import { PresenceService } from "../src/service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const screenshotArg = process.argv.find((a) => a.startsWith("--screenshot="));
const tabArg = process.argv.find((a) => a.startsWith("--tab="));
const screenshotPath = screenshotArg ? screenshotArg.split("=")[1] : null;
const startTab = tabArg ? tabArg.split("=")[1] : "overview";
// Автозапуск с Windows открывает приложение сразу в трее, без окна.
const startHidden = process.argv.includes("--hidden") && !screenshotPath;

const RELEASES_API = "https://api.github.com/repos/SaberFromFate/destiny2-rich-presence/releases/latest";
const { autoUpdater } = electronUpdater;

let win = null;
let tray = null;
let service = null;
let config = null;
let isQuitting = false;
let trayHintShown = false;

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
    bungieApiKey: c.bungieApiKey,
    bungieName: c.bungieName,
    oauth: c.oauth,
    language: c.language,
    updateIntervalSec: c.updateIntervalSec,
    buttons: c.buttons,
    joinButton: c.joinButton,
    autoStart: c.autoStart,
    launchAtLogin: c.launchAtLogin,
    closeToTray: c.closeToTray,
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
    updateTrayMenu();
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

/* ---------------- трей ---------------- */

function showWindow() {
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  if (tray) return;
  const icon = nativeImage
    .createFromPath(path.join(__dirname, "assets", "icon.png"))
    .resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.on("click", showWindow);
  tray.on("double-click", showWindow);
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const running = Boolean(service?.state?.running);
  tray.setToolTip(
    running ? "Destiny 2 Rich Presence · в эфире" : "Destiny 2 Rich Presence · остановлено",
  );
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Открыть", click: showWindow },
      { type: "separator" },
      {
        label: running ? "Остановить присутствие" : "Запустить присутствие",
        click: async () => {
          try {
            if (running) {
              await service?.stop();
            } else {
              if (!service) createService();
              await service.start();
            }
          } catch (error) {
            send("log", error.message);
          }
        },
      },
      { type: "separator" },
      {
        label: "Выход",
        click: async () => {
          isQuitting = true;
          try {
            await service?.stop();
          } catch {
            /* выходим */
          }
          app.quit();
        },
      },
    ]),
  );
}

/** Автозапуск при входе в Windows: регистрируем исполняемый файл приложения. */
function applyLaunchAtLogin(enabled) {
  if (process.platform !== "win32") return;
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath,
      // В режиме разработки запускаем не electron.exe, а папку проекта.
      // --hidden — стартовать сразу в трее, не показывая окно.
      args: app.isPackaged ? ["--hidden"] : [ROOT, "--hidden"],
    });
  } catch (error) {
    console.log("[autostart]", error.message);
  }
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
    title: "Destiny 2",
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
    // При автозапуске окно остаётся скрытым: приложение живёт в трее.
    if (!startHidden) win.show();
    if (screenshotPath) {
      win.show();
      setTimeout(() => captureAndQuit(screenshotPath), 7000);
    }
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
            large_image: "https://cdn.cloudflare.steamstatic.com/steam/apps/1085660/header.jpg",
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

  win.on("close", (event) => {
    if (isQuitting || readConfig().closeToTray === false) return;
    // Присутствие продолжает работать, окно просто прячется в трей.
    event.preventDefault();
    win.hide();
    if (!trayHintShown) {
      trayHintShown = true;
      try {
        tray?.displayBalloon({
          title: "Destiny 2 Rich Presence",
          content: "Приложение свёрнуто в трей и продолжает обновлять статус.",
          iconType: "info",
        });
      } catch {
        /* подсказка не критична */
      }
    }
  });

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

/** Прогресс скачивания обновления уходит в окно настроек. */
function setupUpdater() {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.on("download-progress", (progress) => {
    send("update-progress", {
      phase: "downloading",
      percent: Math.max(0, Math.min(100, Math.round(progress?.percent ?? 0))),
      transferred: progress?.transferred ?? 0,
      total: progress?.total ?? 0,
    });
  });
  autoUpdater.on("error", (error) => {
    console.log("[updater]", error?.message ?? error);
    send("update-progress", { phase: "error", error: error?.message ?? String(error) });
  });
}

function registerIpc() {  ipcMain.handle("config:get", () => ({
    config: publicConfig(),
    paths: { config: CONFIG_PATH, data: DATA_DIR },
    version: app.getVersion(),
  }));

  ipcMain.handle("config:save", async (_event, patch) => {
    try {
      const current = readConfig();
      const next = {
        ...current,
        ...pick(patch, [
          "bungieApiKey",
          "bungieName",
          "language",
          "profileUrl",
        ]),
        oauth: { ...current.oauth, ...(patch.oauth ?? {}) },
        updateIntervalSec: Number(patch.updateIntervalSec ?? current.updateIntervalSec) || 25,
        buttons: patch.buttons ?? current.buttons,
        joinButton: patch.joinButton ?? current.joinButton,
        autoStart: patch.autoStart ?? current.autoStart,
        launchAtLogin: patch.launchAtLogin ?? current.launchAtLogin,
        closeToTray: patch.closeToTray ?? current.closeToTray,
      };
      validateConfig(next);
      config = next;
      saveConfig(config);
      if (next.launchAtLogin !== current.launchAtLogin) applyLaunchAtLogin(next.launchAtLogin);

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

  ipcMain.handle("app:check-updates", async () => {
    try {
      // net.fetch использует системный прокси и настройки сети Windows.
      const response = await net.fetch(RELEASES_API, {
        headers: {
          "User-Agent": `Destiny2-RichPresence/${app.getVersion()}`,
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw new Error(`GitHub ответил ${response.status}`);
      const release = await response.json();
      const current = app.getVersion();
      const latest = String(release.tag_name ?? release.name ?? "").replace(/^v/i, "");
      if (!latest) throw new Error("Не удалось определить версию релиза");
      return {
        ok: true,
        current,
        latest,
        available: compareVersions(latest, current) > 0,
        url: release.html_url,
        name: release.name,
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle("app:install-update", async () => {
    if (!app.isPackaged) {
      return { ok: false, error: "Установка обновлений доступна только в установленной версии." };
    }
    try {
      // electron-updater сам скачает latest.yml, проверит контрольную сумму
      // и тихо поставит новую версию поверх текущей.
      const result = await autoUpdater.checkForUpdates();
      if (!result?.updateInfo) {
        return { ok: false, error: "Не удалось найти обновление на GitHub." };
      }
      send("update-progress", { phase: "downloading", percent: 0 });
      await autoUpdater.downloadUpdate();
      send("update-progress", { phase: "ready", percent: 100 });

      // Перед заменой файлов снимаем присутствие и выходим.
      await service?.stop();
      isQuitting = true;
      setTimeout(() => {
        try {
          autoUpdater.quitAndInstall(true, true);
        } catch {
          app.quit();
        }
      }, 300);
      return { ok: true };
    } catch (error) {
      send("update-progress", { phase: "error", error: error.message });
      return { ok: false, error: error.message };
    }
  });

}

app.whenReady().then(async () => {
  app.setAppUserModelId("com.destiny2.richpresence");

  // Второй экземпляр ломал бы RPC и занимал порт OAuth-callback.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("second-instance", () => showWindow());

  migrateStoredToken();
  registerIpc();
  setupUpdater();
  createTray();
  createWindow();

  const cfg = readConfig();
  applyLaunchAtLogin(cfg.launchAtLogin);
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

// Завершение сеанса Windows не должно упираться в «свернуть в трей».
app.on("query-session-end", () => {
  isQuitting = true;
});

app.on("window-all-closed", async () => {
  try {
    await service?.stop();
  } finally {
    app.quit();
  }
});

app.on("before-quit", async () => {
  isQuitting = true;
  try {
    await service?.stop();
  } catch {
    /* выходим */
  }
});

app.on("will-quit", () => {
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null;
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

/** Сравнение версий вида 0.3.0 / v0.3.0-beta: -1, 0 или 1. */
function compareVersions(a, b) {
  const parse = (value) =>
    String(value)
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);
  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}
