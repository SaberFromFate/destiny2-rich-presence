#!/usr/bin/env node
/**
 * Консольная версия Destiny 2 Rich Presence.
 *
 *   npm run cli          обычный режим (Discord + Bungie API)
 *   npm run demo         демонстрация оформления
 *   node src/index.js --dry    показать JSON присутствия и выйти
 */
import { ConfigError, loadConfig } from "./config.js";
import { PresenceService } from "./service.js";
import { Rpc } from "./rpc.js";
import { Card } from "./ui.js";
import { buildPresence } from "./presence.js";
import { color, paint, sleep } from "./util.js";

const args = new Set(process.argv.slice(2));
const flags = {
  demo: args.has("--demo"),
  dry: args.has("--dry"),
  once: args.has("--once"),
  help: args.has("--help") || args.has("-h"),
};

const card = new Card();
let service = null;
let stopping = false;

if (flags.help) {
  printHelp();
  process.exit(0);
}

function log(message) {
  card.clear();
  process.stdout.write(`${paint(color.dimGray, "·")} ${message}\n`);
}

async function main() {
  printBanner();

  let config;
  try {
    config = loadConfig({ tolerateMissing: flags.demo });
  } catch (error) {
    if (error instanceof ConfigError) {
      card.clear();
      console.error(paint(color.red, "Конфигурация не готова:"));
      for (const problem of error.problems) console.error(`  • ${problem}`);
      console.error(`\nЗапустите ${paint(color.gold, "npm run setup")} или откройте приложение (npm start).`);
      process.exit(1);
    }
    throw error;
  }

  if (flags.demo) {
    await runDemo(config);
    return;
  }

  service = new PresenceService(config, { connectRpc: !flags.dry });
  service.on("log", (message) => log(message));
  service.on("state", (state) => render(state));

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    card.clear();
    console.log(paint(color.dimGray, "\nВыключаюсь, присутствие снято."));
    await service.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("uncaughtException", (error) => log(`Непредвиденная ошибка: ${error.message}`));

  await service.start();

  if (flags.dry) {
    console.log(JSON.stringify(service.getState().presence, null, 2));
    await service.stop();
    process.exit(0);
  }

  if (flags.once) {
    await sleep(1500);
    await shutdown();
  }
}

function render(state) {
  card.render({
    snapshot: state.snapshot,
    rpcReady: state.rpcReady,
    apiCalls: state.apiCalls,
    nextUpdateAt: state.nextUpdateAt,
    profileName: state.membership?.displayName,
    error: state.error,
  });
}

/* ------------------------------------------------------------------ */
/* Демо-режим: показывает, как выглядит карточка, без запросов к Bungie */
/* ------------------------------------------------------------------ */

const DEMO_ART = "https://cdn.cloudflare.steamstatic.com/steam/apps/1085660/header.jpg";
const DEMO_LOGO = "https://cdn.cloudflare.steamstatic.com/steam/apps/1085660/logo.png";

const DEMO_SCENES = [
  {
    status: "activity",
    activity: { name: "Королевская падаль", typeName: "Рейд", image: DEMO_ART, startedAt: 0 },
    subclass: { name: "Призматический охотник", element: { key: "prismatic" }, icon: DEMO_LOGO },
    guardian: { className: "Охотник", light: 2020 },
  },
  {
    status: "activity",
    activity: { name: "Ночная охота: Грандмастер", typeName: "Страйк", image: DEMO_ART, startedAt: 0 },
    subclass: { name: "Страж Солнца", element: { key: "solar" }, icon: DEMO_LOGO },
    guardian: { className: "Титан", light: 2015 },
  },
  {
    status: "activity",
    activity: { name: "Испытание Осириса", typeName: "Горнило", image: DEMO_ART, startedAt: 0 },
    subclass: { name: "Колдун Пустоты", element: { key: "void" }, icon: DEMO_LOGO },
    guardian: { className: "Колдун", light: 2018 },
  },
  {
    status: "orbit",
    activity: null,
    subclass: { name: "Нитеносец", element: { key: "strand" }, icon: DEMO_LOGO },
    guardian: { className: "Охотник", light: 2020, emblemBackground: DEMO_ART },
  },
];

async function runDemo(config) {
  log(paint(color.gold, "Демо-режим: данные вымышленные, оформление настоящее."));
  const sceneStart = Date.now();
  const runtime = { sessionStart: sceneStart };

  const sceneAt = () => {
    const index = Math.floor((Date.now() - sceneStart) / 20000) % DEMO_SCENES.length;
    const scene = structuredClone(DEMO_SCENES[index]);
    if (scene.activity) scene.activity.startedAt = Date.now() - (42 * 60 + 17) * 1000;
    return { ...scene, fetchedAt: Date.now() };
  };

  let rpc = null;
  if (config.discordClientId) {
    rpc = new Rpc({ clientId: config.discordClientId, log });
    try {
      await rpc.connect();
    } catch (error) {
      log(error.message);
      rpc = null;
    }
  }

  const loop = async () => {
    const snapshot = sceneAt();
    const payload = buildPresence(snapshot, config, runtime);
    if (flags.dry) {
      card.clear();
      console.log(JSON.stringify(payload, null, 2));
    } else if (rpc?.ready) {
      await rpc.setActivity(payload);
    }
    card.render({
      snapshot,
      rpcReady: Boolean(rpc?.ready),
      apiCalls: 0,
      nextUpdateAt: Date.now() + 5000,
      profileName: "демо",
    });
    if (flags.once) {
      await sleep(4000);
      await rpc?.destroy();
      process.exit(0);
    }
    setTimeout(loop, 5000);
  };

  await loop();
  process.on("SIGINT", async () => {
    await rpc?.clear();
    await rpc?.destroy();
    process.exit(0);
  });
}

/* ------------------------------------------------------------------ */

function printBanner() {
  console.log(paint(color.violet, "  ◈  D E S T I N Y  2"));
  console.log(paint(color.dimGray, "     rich presence\n"));
}

function printHelp() {
  console.log(`
Destiny 2 Rich Presence (консоль)

  npm run cli         запуск с Discord и Bungie API
  npm run demo        демонстрация оформления
  npm start           графическое приложение

  node src/index.js --dry      вывести JSON присутствия без Discord
  node src/index.js --once     обновить один раз и выйти
`);
}

await main();
