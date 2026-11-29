/**
 * Готовит пак картинок для Discord Art Assets.
 *
 *   node scripts/build-assets.mjs [--dry]
 *
 * Логика:
 *   • сюжет, потерянные секторы и патруль получают арт локации;
 *   • все остальные активности — арт конкретной активности (pgcrImage);
 *   • орбита и «вне игры» — ключевой арт.
 *
 * Ключи: art-<имя файла картинки> для активностей, loc-<локация> для планет.
 * Лимит Discord — 300 ассетов, поэтому самые редкие картинки отбрасываются.
 */
import fs from "node:fs";
import path from "node:path";
import { CONFIG_PATH, DATA_DIR } from "../src/config.js";

const DRY = process.argv.includes("--dry");
const OUT_DIR = path.join("assets", "discord");
const MAP_FILE = path.join("src", "discord-assets.json");
const HERO = "https://cdn.cloudflare.steamstatic.com/steam/apps/1085660/library_hero.jpg";
const LIMIT = 295;

/** Типы, которым нужен арт планеты, а не кадр активности. */
const LOCATION_TYPES = new Set(["Story", "Lost Sector", "Explore", "Patrol"]);

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, ""));
if (!config.bungieApiKey) {
  console.error("Нужен bungieApiKey в config.json");
  process.exit(1);
}
const headers = { "X-API-Key": config.bungieApiKey };

const worldFile = fs.readdirSync(DATA_DIR).find((name) => name.startsWith("world-"));
const world = JSON.parse(fs.readFileSync(path.join(DATA_DIR, worldFile), "utf8"));
const activities = Object.entries(world.activities);
console.log(`манифест ${world.version} · активностей ${activities.length}`);

const slugify = (text) =>
  String(text)
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

async function entity(type, hash) {
  const response = await fetch(`https://www.bungie.net/Platform/Destiny2/Manifest/${type}/${hash}/`, { headers });
  const json = await response.json();
  return json.Response ?? null;
}

/* ---------- названия типов и локаций ---------- */

const typeHashes = new Set();
const destHashes = new Set();
for (const [, value] of activities) {
  if (value[1]) typeHashes.add(String(value[1]));
  if (value[4]) destHashes.add(String(value[4]));
}

const typeNames = new Map();
for (const hash of typeHashes) {
  const def = await entity("DestinyActivityTypeDefinition", hash);
  typeNames.set(hash, def?.displayProperties?.name ?? "");
}

const destNames = new Map();
for (const hash of destHashes) {
  const def = await entity("DestinyDestinationDefinition", hash);
  destNames.set(hash, def?.displayProperties?.name ?? "");
}
console.log(`типов ${typeNames.size}, локаций ${destNames.size}`);

/* ---------- арт локаций: самый частый кадр патруля на этой планете ---------- */

const patrolByDest = new Map();
for (const [, value] of activities) {
  const [, typeHash, pgcr, , destinationHash] = value;
  if (typeNames.get(String(typeHash)) !== "Explore") continue;
  if (!pgcr || pgcr.includes("placeholder") || !destinationHash) continue;
  if (!patrolByDest.has(String(destinationHash))) patrolByDest.set(String(destinationHash), new Map());
  const bucket = patrolByDest.get(String(destinationHash));
  bucket.set(pgcr, (bucket.get(pgcr) ?? 0) + 1);
}

const destinationArt = new Map(); // destinationHash -> pgcr
for (const [destinationHash, bucket] of patrolByDest) {
  const [pgcr] = [...bucket.entries()].sort((a, b) => b[1] - a[1])[0];
  destinationArt.set(destinationHash, pgcr);
}

/* ---------- выбор картинки для каждой активности ---------- */

const chosen = new Map(); // activityHash -> pgcr
let withoutArt = 0;

for (const [hash, value] of activities) {
  const [, typeHash, pgcr, , destinationHash] = value;
  const typeName = typeNames.get(String(typeHash)) ?? "";

  if (LOCATION_TYPES.has(typeName)) {
    const locationArt = destinationArt.get(String(destinationHash));
    if (locationArt) {
      chosen.set(hash, locationArt);
      continue;
    }
  }

  if (pgcr && !pgcr.includes("placeholder")) chosen.set(hash, pgcr);
  else withoutArt += 1;
}

/* ---------- лимит Discord: 300 ассетов ---------- */

const usage = new Map();
for (const pgcr of chosen.values()) usage.set(pgcr, (usage.get(pgcr) ?? 0) + 1);

let artList = [...usage.keys()];
if (artList.length > LIMIT) {
  const keep = new Set(
    [...usage.entries()].sort((a, b) => b[1] - a[1]).slice(0, LIMIT).map(([pgcr]) => pgcr),
  );
  for (const [hash, value] of activities) {
    if (!chosen.has(hash) || keep.has(chosen.get(hash))) continue;
    const typeHash = String(value[1]);
    const sample = activities.find(([h, v]) => String(v[1]) === typeHash && chosen.has(h) && keep.has(chosen.get(h)));
    if (sample) chosen.set(hash, chosen.get(sample[0]));
    else chosen.delete(hash);
  }
  console.log(`лимит ${LIMIT}: отброшено ${artList.length - keep.size} редких картинок`);
  artList = [...new Set(chosen.values())];
}

console.log(`активностей с артом: ${chosen.size} (без арта: ${withoutArt})`);
console.log(`уникальных картинок: ${artList.length} (+1 арт орбиты)`);
const locationArts = new Set(destinationArt.values());
console.log(`активностей с артом локации: ${[...chosen.values()].filter((pgcr) => locationArts.has(pgcr)).length}`);

if (DRY) {
  const byType = new Map();
  for (const [hash, value] of activities) {
    if (!chosen.has(hash)) continue;
    const name = typeNames.get(String(value[1])) || "?";
    byType.set(name, (byType.get(name) ?? 0) + 1);
  }
  console.log("\nактивностей по типам:");
  for (const [name, count] of [...byType.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`${String(count).padStart(4)}  ${name}`);
  }
  process.exit(0);
}

/* ---------- ключи ---------- */

const locationKeyByPgcr = new Map(); // pgcr -> loc-*
for (const [destinationHash, pgcr] of destinationArt) {
  const name = destNames.get(String(destinationHash)) ?? "";
  if (!name) continue;
  const key = `loc-${slugify(name).slice(0, 46)}`;
  if (!locationKeyByPgcr.has(pgcr)) locationKeyByPgcr.set(pgcr, key);
}

const pgcrToKey = new Map();
const usedKeys = new Map();

/** Discord не принимает ключи длиннее 50 символов. */
const KEY_MAX = 50;
const shortHash = (text) => {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return hash.toString(36).slice(0, 5);
};

function keyFor(pgcr) {
  if (pgcrToKey.has(pgcr)) return pgcrToKey.get(pgcr);

  const locationKey = locationKeyByPgcr.get(pgcr);
  const base = path.basename(new URL(pgcr, "https://www.bungie.net").pathname, path.extname(pgcr));
  const prefix = locationKey ? "loc-" : "art-";
  const slug = slugify(base);
  const room = KEY_MAX - prefix.length;

  let key = prefix + slug.slice(0, room);
  if (usedKeys.has(key) && usedKeys.get(key) !== pgcr) {
    const suffix = `-${shortHash(pgcr)}`;
    key = prefix + slug.slice(0, room - suffix.length) + suffix;
  }

  usedKeys.set(key, pgcr);
  pgcrToKey.set(pgcr, key);
  return key;
}

/* ---------- скачивание ---------- */

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const file of fs.readdirSync(OUT_DIR)) {
  if (/\.(jpg|jpeg|png|webp)$/i.test(file)) fs.unlinkSync(path.join(OUT_DIR, file));
}

let total = 0;
let count = 0;
async function download(source, key) {
  const url = source.startsWith("http") ? source : `https://www.bungie.net${source}`;
  const ext = path.extname(new URL(url).pathname) || ".jpg";
  const file = path.join(OUT_DIR, `${key}${ext}`);

  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      fs.writeFileSync(file, buffer);
      total += buffer.length;
      count += 1;
      if (count % 25 === 0) console.log(`  скачано ${count}/${artList.length + 1}`);
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw new Error(`не скачалось ${url}: ${lastError?.message}`);
}

for (const pgcr of artList) await download(pgcr, keyFor(pgcr));
await download(HERO, "art-orbit");

/* ---------- маппинг ---------- */

const mapping = {
  generatedAt: new Date().toISOString(),
  version: world.version,
  realm: "https://www.bungie.net",
  activities: {},
  types: {},
  destinations: {},
  orbit: "art-orbit",
  offline: "art-orbit",
  generic: "art-orbit",
};

for (const [hash, pgcr] of chosen) mapping.activities[hash] = keyFor(pgcr);

// Фолбэк для новой активности, которой ещё нет в маппинге.
for (const typeHash of typeNames.keys()) {
  const bucket = new Map();
  for (const [hash, value] of activities) {
    if (String(value[1]) !== String(typeHash)) continue;
    const pgcr = chosen.get(hash);
    if (!pgcr) continue;
    bucket.set(pgcr, (bucket.get(pgcr) ?? 0) + 1);
  }
  if (!bucket.size) continue;
  const [pgcr] = [...bucket.entries()].sort((a, b) => b[1] - a[1])[0];
  mapping.types[String(typeHash)] = keyFor(pgcr);
}

for (const [destinationHash, pgcr] of destinationArt) {
  const key = keyFor(pgcr);
  if (key.startsWith("loc-")) mapping.destinations[String(destinationHash)] = key;
}

fs.writeFileSync(MAP_FILE, JSON.stringify(mapping, null, 2) + "\n", "utf8");

const readme = [
  "Загрузка арта в Discord",
  "",
  "1. Откройте https://discord.com/developers/applications/1576355386972180692/rich-presence/assets",
  "2. Выделите все файлы в этой папке и перетащите на страницу.",
  "3. Ключ ассета = имя файла без расширения.",
  "4. Вернитесь в приложение — ассеты подхватятся сами.",
  "",
  `Файлов: ${count}`,
].join("\n");
fs.writeFileSync(path.join(OUT_DIR, "КАК-ЗАГРУЗИТЬ.txt"), readme, "utf8");

const files = fs.readdirSync(OUT_DIR).filter((name) => /\.(jpg|jpeg|png)$/i.test(name));
console.log(`\nготово: ${files.length} файлов, ${(total / 1048576).toFixed(1)} МБ`);
console.log(`маппинг: ${MAP_FILE} (активностей ${Object.keys(mapping.activities).length})`);
