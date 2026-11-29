/**
 * Точка входа Electron.
 *
 * Обязан быть CommonJS и загружаться раньше основного кода: нужно выставить
 * D2RP_DATA_DIR до того, как src/config.js посчитает пути. У установленного
 * приложения asar только для чтения, поэтому конфиг и кэш живут в %APPDATA%.
 */
const path = require("node:path");
const { app } = require("electron");

if (app.isPackaged) {
  process.env.D2RP_DATA_DIR = app.getPath("userData");
}
process.env.D2RP_PROJECT_DIR = path.resolve(__dirname, "..");

import("./main.js").catch((error) => {
  console.error("[bootstrap]", error);
  app.quit();
});
