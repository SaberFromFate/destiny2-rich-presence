#!/usr/bin/env node
/**
 * Мастер настройки: спрашивает ключи, проверяет их и пишет config.json.
 */
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import fs from "node:fs";
import { CONFIG_PATH, DEFAULTS, saveConfig, validateConfig, ConfigError } from "./config.js";
import { BungieClient } from "./bungie.js";
import { Rpc } from "./rpc.js";
import { color, paint } from "./util.js";

const ask = readline.createInterface({ input, output });

if (!input.isTTY) {
  console.error(
    paint(
      color.red,
      "Мастеру нужен интерактивный терминал. Запустите «npm run setup» в PowerShell или Windows Terminal.",
    ),
  );
  process.exit(1);
}

process.on("unhandledRejection", (error) => {
  ask.close();
  console.error(paint(color.red, `\nНастройка прервана: ${error?.message ?? error}\n`));
  process.exit(1);
});

const bold = (s) => paint(color.bold + color.white, s);
const dim = (s) => paint(color.dimGray, s);
const gold = (s) => paint(color.gold, s);
const red = (s) => paint(color.red, s);
const green = (s) => paint(color.green, s);

console.log(`
${gold("◈")} ${bold("Destiny 2 · Rich Presence — настройка")}

Понадобятся две вещи:

  ${bold("1. Discord Application ID")}
     discord.com/developers/applications → New Application
     Назовите приложение ${gold("Destiny 2")} — именно это имя увидят друзья.
     General Information → Application ID.

  ${bold("2. Bungie API Key")}
     bungie.net → Applications → Create New App → API Key.
     OAuth не нужен, достаточно ключа.

`);

const existing = readExisting();

const clientId = await askText(
  `Discord Application ID${existing.discordClientId ? dim(` [${existing.discordClientId}]`) : ""}: `,
  (value) => (/^\d{17,20}$/.test(value) ? null : "Это 17–20 цифр из Application ID."),
  existing.discordClientId,
);

const apiKey = await askText(
  `Bungie API Key${existing.bungieApiKey ? dim(" [сохранён]") : ""}: `,
  (value) => (value.length >= 20 ? null : "Ключ выглядит слишком коротким."),
  existing.bungieApiKey,
);

const bungieName = await askText(
  `Имя стража в Bungie (например, Guardian#1234)${existing.bungieName ? dim(` [${existing.bungieName}]`) : ""}: `,
  (value) => (value.trim().length >= 2 ? null : "Введите имя стража."),
  existing.bungieName,
);

console.log(`\n${dim("Проверяю Bungie API…")}`);
const bungie = new BungieClient({ apiKey, language: existing.language || DEFAULTS.language });
let membership;
try {
  membership = await bungie.resolveMembership(bungieName);
  console.log(`${green("✔")} Найден страж: ${bold(membership.displayName)}`);
  if (membership.isPublic === false) {
    console.log(
      `${gold("!")} Профиль закрыт. Включите bungie.net → Settings → Privacy → Destiny 2 Profile = Public, иначе активность не видна.`,
    );
  }
} catch (error) {
  console.log(`${red("✖")} ${error.message}`);
  const proceed = await askText("Сохранить конфигурацию всё равно? (y/N): ", null, "n");
  if (!/^y/i.test(proceed)) {
    ask.close();
    process.exit(1);
  }
}

console.log(`\n${dim("Проверяю подключение к Discord…")}`);
const rpc = new Rpc({ clientId });
try {
  await rpc.connect();
  console.log(`${green("✔")} Discord отвечает, присутствие будет работать.`);
} catch (error) {
  console.log(`${red("✖")} ${error.message}`);
} finally {
  await rpc.destroy();
}

const config = {
  ...DEFAULTS,
  ...existing,
  discordClientId: clientId,
  bungieApiKey: apiKey,
  bungieName: bungieName.trim(),
  membershipType: membership?.membershipType ?? existing.membershipType ?? 0,
  membershipId: membership?.membershipId ?? existing.membershipId ?? "",
};

try {
  validateConfig(config);
  saveConfig(config);
  console.log(`\n${green("✔")} Готово: ${CONFIG_PATH}`);
  console.log(`  Запуск: ${gold("npm start")}\n`);
} catch (error) {
  console.log(`\n${red("✖")} Конфигурация не сохранилась:`);
  if (error instanceof ConfigError) for (const p of error.problems) console.log(`  • ${p}`);
  else console.log(`  • ${error.message}`);
  process.exit(1);
}

ask.close();

/* ------------------------------------------------------------------ */

function readExisting() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return {};
  }
}

async function askText(question, validate, fallback) {
  for (;;) {
    const raw = await askLine(question);
    const value = raw.trim() || (fallback ?? "");
    if (!value) {
      console.log(red("  Значение обязательно."));
      continue;
    }
    const problem = validate ? validate(value) : null;
    if (problem) {
      console.log(red(`  ${problem}`));
      continue;
    }
    return value;
  }
}

/** question() не переживает конец ввода — обрабатываем это сами. */
function askLine(question) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const onClose = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Ввод завершён"));
    };
    ask.once("close", onClose);
    ask.question(question).then(
      (value) => {
        if (settled) return;
        settled = true;
        ask.off("close", onClose);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        ask.off("close", onClose);
        reject(error);
      },
    );
  });
}
