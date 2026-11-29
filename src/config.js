/**
 * Загрузка и проверка config.json.
 * Отсутствующие поля берутся из DEFAULTS, переменные окружения имеют приоритет.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

/**
 * Установленное приложение не может писать рядом с кодом (asar только для чтения),
 * поэтому Electron-оболочка задаёт D2RP_DATA_DIR = %APPDATA%/... перед загрузкой.
 */
const BASE_DIR = process.env.D2RP_DATA_DIR || ROOT;
export const CONFIG_PATH = path.join(BASE_DIR, "config.json");
export const DATA_DIR = path.join(BASE_DIR, "data");

/**
 * Ключи, вшитые в сборку: пользователю не нужно ничего настраивать.
 * Файл не коммитится (см. .gitignore) и генерируется из секретов CI.
 */
function readBundledDefaults() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, "src", "bundled-defaults.json"), "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return {};
  }
}

export const DEFAULTS = {
  // Discord application id — вшит наш, менять не обязательно
  discordClientId: "1576355386972180692",
  // Ключ Bungie API (bungie.net -> Applications -> Create New App -> API Key)
  bungieApiKey: "",
  // "Guardian#1234" или "Guardian" (если у аккаунта нет кода)
  bungieName: "",
  // OAuth-приложение Bungie: вход в браузере и автообновление токена
  oauth: {
    clientId: "",
    clientSecret: "",
    redirectUrl: "https://127.0.0.1:7778/callback",
  },
  // Можно указать вручную вместо bungieName
  membershipType: 0,
  membershipId: "",
  // Язык названий из манифеста: ru, en, de, fr, es, it, ja, ko, pl, pt-br, zh-chs, zh-cht
  language: "ru",
  // Как часто опрашивать Bungie API (сек). 20–30 — разумный минимум.
  updateIntervalSec: 25,
  // Кнопки под присутствием (Bungie.net и Steam)
  buttons: true,
  // Кнопка «Присоединиться» через Steam (если игра запущена и найден connect-код)
  joinButton: true,
  // Необязательная ссылка на свой профиль для первой кнопки
  profileUrl: "",
  // Запускать присутствие сразу при открытии приложения
  autoStart: true,
  // Запускать само приложение при входе в Windows
  launchAtLogin: false,
  // Закрытие окна сворачивает приложение в трей, а не завершает его
  closeToTray: true,
  // Красивая живая карточка в консоли
  showCard: true,
  verbose: false,
};

const ENV = {
  discordClientId: "D2RP_DISCORD_CLIENT_ID",
  bungieApiKey: "D2RP_BUNGIE_API_KEY",
  bungieName: "D2RP_BUNGIE_NAME",
};

export class ConfigError extends Error {
  constructor(problems) {
    super(problems.join("\n"));
    this.name = "ConfigError";
    this.problems = problems;
  }
}

export function loadConfig({ tolerateMissing = false } = {}) {
  const bundled = readBundledDefaults();
  let fileConfig = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      const raw = fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, "");
      fileConfig = JSON.parse(raw);
    } catch (error) {
      throw new ConfigError([`config.json не читается: ${error.message}`]);
    }
  } else if (!tolerateMissing) {
    throw new ConfigError([
      "Не найден config.json.",
      "Запустите «npm run setup» или скопируйте config.example.json в config.json.",
    ]);
  }

  const config = { ...DEFAULTS, ...bundled, ...fileConfig };
  config.oauth = { ...DEFAULTS.oauth, ...(bundled.oauth ?? {}), ...(fileConfig.oauth ?? {}) };
  for (const [key, envName] of Object.entries(ENV)) {
    if (process.env[envName]) config[key] = process.env[envName];
  }

  config.updateIntervalSec = Number(config.updateIntervalSec) || DEFAULTS.updateIntervalSec;
  // 5 секунд — нижняя граница: Discord принимает до 5 обновлений за 20 секунд.
  config.updateIntervalSec = Math.min(300, Math.max(5, config.updateIntervalSec));
  config.membershipType = Number(config.membershipType) || 0;
  config.buttons = config.buttons !== false;
  config.joinButton = config.joinButton !== false;
  config.showCard = config.showCard !== false;
  config.autoStart = config.autoStart !== false;
  config.launchAtLogin = config.launchAtLogin === true;
  config.closeToTray = config.closeToTray !== false;

  if (!tolerateMissing) validateConfig(config);
  return config;
}

export function validateConfig(config) {
  const problems = [];
  if (!String(config.discordClientId ?? "").trim()) {
    problems.push("discordClientId пуст — укажите Application ID вашего Discord-приложения.");
  } else if (!/^\d{17,20}$/.test(String(config.discordClientId))) {
    problems.push("discordClientId должен состоять из 17–20 цифр (это Application ID, не токен).");
  }
  if (!config.bungieApiKey) {
    problems.push("bungieApiKey пуст — создайте приложение на bungie.net и скопируйте API Key.");
  }
  const hasOauth = Boolean(config.oauth?.clientId && config.oauth?.clientSecret);
  if (!config.bungieName && !hasOauth && !(config.membershipType && config.membershipId)) {
    problems.push('Укажите bungieName в формате "Guardian#1234" или настройте вход через Bungie (OAuth).');
  }
  if (problems.length) throw new ConfigError(problems);
}

export function saveConfig(config) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + "\n", "utf8");
}

export function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
