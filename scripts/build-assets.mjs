/**
 * Готовит пак картинок для Discord Art Assets.
 *
 *   node scripts/build-assets.mjs
 *
 * Скачивает из манифеста:
 *   • по одной картинке на тип активности (рейд, страйк, горнило…);
 *   • отдельный арт для каждого рейда (по хешу);
 *   • ключевой арт для орбиты и «вне игры».
 * Раскладывает в assets/discord и пишет src/discord-assets.json.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_PATH, DATA_DIR } from "../src/config.js";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const OUT_DIR = path.join(ROOT, "assets", "discord");
const MAP_FILE = path.join(ROOT, "src", "discord-assets.json");
const HERO = "https://cdn.cloudflare.steamstatic.com/steam/apps/1085660/library_hero.jpg";

const TYPES_TO_SKIP = new Set([
  "Private Match",
  "Doubles",
  "Crawl",
  "Sparrow Racing League",
  "Lighthouse Simulation",
  "The Sundial",
  "The Reckoning",
  "Forge Ignition",
  "Heavy Metal: Supremacy",
  "The Lawless Frontier",
]);

const TYPE_SLUGS = {
  Raid: "raid",
  Strike: "strike",
  "Vanguard Op": "vanguard",
  "The Crucible": "crucible",
  "Trials of Osiris": "trials",
  "Iron Banner": "iron-banner",
  Gambit: "gambit",
  "Gambit Prime": "gambit-prime",
  Explore: "patrol",
  Story: "story",
  "Seasonal Arena": "seasonal",
  "Exotic Mission": "exotic-mission",
  Social: "social",
  "Solo Ops": "solo-ops",
  Onslaught: "onslaught",
  Mayhem: "mayhem",
  Rumble: "rumble",
};

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, ""));
const apiKey = config.bungieApiKey;
if (!apiKey) {
  console.error("Нужен bungieApiKey в config.json");
  process.exit(1);
}

const headers = { "X-API-Key": apiKey };

const worldFile = fs.readdirSync(DATA_DIR).find((name) => name.startsWith("world-"));
if (!worldFile) {
  console.error("Нет кэша манифеста. Запустите приложение один раз (npm start), потом повторите.");
  process.exit(1);
}
const world = JSON.parse(fs.readFileSync(path.join(DATA_DIR, worldFile), "utf8"));
console.log(`манифест: ${world.version} · активностей: ${Object.keys(world.activities).length}`);

const slugify = (text) =>
  String(text)
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

async function entity(type, hash) {
  const response = await fetch(`https://www.bungie.net/Platform/Destiny2/Manifest/${type}/${hash}/`, { headers });
  const json = await response.json();
  return json.Response ?? null;
}

async function download(url, file) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(file, buffer);
  return buffer.length;
}

/** Для каждого типа активностей — самая частая картинка среди его активностей. */
function pickTypeImages() {
  const byType = new Map();
  for (const [hash, value] of Object.entries(world.activities)) {
    const [, typeHash, pgcr] = value;
    if (!pgcr || pgcr.includes("placeholder")) continue;
    if (!byType.has(typeHash)) byType.set(typeHash, { total: 0, images: new Map() });
    const bucket = byType.get(typeHash);
    bucket.total += 1;
    bucket.images.set(pgcr, (bucket.images.get(pgcr) ?? 0) + 1);
  }
  return byType;
}

const typeBuckets = pickTypeImages();
const typeHashes = [...new Set(Object.values(world.activities).map((value) => String(value[1])))];
console.log(`типов всего: ${typeHashes.length}, запрашиваю названия…`);

const typeNames = new Map();
for (const typeHash of typeHashes) {
  const def = await entity("DestinyActivityTypeDefinition", typeHash);
  typeNames.set(typeHash, def?.displayProperties?.name ?? "");
}
fs.mkdirSync(OUT_DIR, { recursive: true });

const plan = [];
for (const [typeHash, bucket] of typeBuckets) {
  const name = typeNames.get(String(typeHash));
  if (!name || TYPES_TO_SKIP.has(name)) continue;
  if (bucket.total < 3) continue;
  const [pgcr] = [...bucket.images.entries()].sort((a, b) => b[1] - a[1])[0];
  const slug = TYPE_SLUGS[name] ?? slugify(name);
  if (!slug) continue;
  plan.push({ key: `type-${slug}`, pgcr, typeHash, label: name });
}

// Все рейды — отдельными картинками, чтобы арт совпадал с конкретным рейдом.
const raidType = [...typeNames.entries()].find(([, name]) => name === "Raid")?.[0];
const raidPlan = [];
if (raidType) {
  const seen = new Set(plan.map((row) => row.pgcr));
  for (const [hash, value] of Object.entries(world.activities)) {
    const [, typeHash, pgcr] = value;
    if (String(typeHash) !== String(raidType) || !pgcr || pgcr.includes("placeholder")) continue;
    if (seen.has(pgcr)) continue;
    seen.add(pgcr);
    const def = await entity("DestinyActivityDefinition", hash);
    const en = def?.displayProperties?.name ?? "";
    const base = slugify(en.split(":")[0]);
    if (!base) continue;
    raidPlan.push({ key: `act-${base}`, hash, pgcr, label: en });
  }
}

/**
 * Локации: вместо сотен кадров сюжетных миссий и Lost Sector показываем
 * картинку планеты, где действие происходит. Патрульные активности
 * дают по одному характерному кадру на каждую локацию.
 */
const patrolByDestination = new Map();
for (const [, value] of Object.entries(world.activities)) {
  const [, typeHash, pgcr, , destinationHash] = value;
  if (!pgcr || pgcr.includes("placeholder") || !destinationHash) continue;
  if (typeNames.get(String(typeHash)) !== "Explore") continue;
  if (!patrolByDestination.has(String(destinationHash))) {
    patrolByDestination.set(String(destinationHash), new Map());
  }
  const bucket = patrolByDestination.get(String(destinationHash));
  bucket.set(pgcr, (bucket.get(pgcr) ?? 0) + 1);
}

const locationPlan = new Map(); // key -> { pgcr, label, destinations: [] }
for (const [destinationHash, bucket] of patrolByDestination) {
  const [pgcr] = [...bucket.entries()].sort((a, b) => b[1] - a[1])[0];
  const def = await entity("DestinyDestinationDefinition", destinationHash);
  const name = def?.displayProperties?.name ?? "";
  if (!name) continue;
  const key = `loc-${slugify(name)}`;
  if (!locationPlan.has(key)) locationPlan.set(key, { key, pgcr, label: name, destinations: [] });
  locationPlan.get(key).destinations.push(destinationHash);
}

console.log(`к загрузке: типов ${plan.length}, рейдов ${raidPlan.length}, локаций ${locationPlan.size}`);

const downloaded = [];
const keys = new Map();

async function fetchTo(key, url, label, extra = {}) {
  const ext = path.extname(new URL(url).pathname) || ".jpg";
  const file = path.join(OUT_DIR, `${key}${ext}`);
  const size = await download(url, file);
  downloaded.push({ key, file, size, label });
  return { key, ...extra };
}

for (const row of [...plan, ...raidPlan]) {
  const url = `https://www.bungie.net${row.pgcr}`;
  const entry = await fetchTo(row.key, url, row.label, { hash: row.hash, typeHash: row.typeHash });
  if (entry.hash) keys.set(String(entry.hash), row.key);
  if (entry.typeHash && !keys.has(`type:${entry.typeHash}`)) keys.set(`type:${entry.typeHash}`, row.key);
}

for (const row of locationPlan.values()) {
  await fetchTo(row.key, `https://www.bungie.net${row.pgcr}`, `${row.label} (локация)`);
}

await fetchTo("art-orbit", HERO, "Орбита / вне игры", { hash: null, typeHash: null });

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

for (const row of plan) mapping.types[String(row.typeHash)] = row.key;
for (const row of raidPlan) mapping.activities[String(row.hash)] = row.key;
for (const row of locationPlan.values()) {
  for (const destinationHash of row.destinations) mapping.destinations[String(destinationHash)] = row.key;
}

// Сюжет, Lost Sector и патруль — «локационные» типы: им нужен арт планеты,
// а не случайный кадр типа. Остальные типы арт локации не перебивает.
const LOCATION_FIRST = new Set(["Story", "Lost Sector", "Explore", "Patrol"]);
for (const [hash, value] of Object.entries(world.activities)) {
  const typeName = typeNames.get(String(value[1])) ?? "";
  if (!LOCATION_FIRST.has(typeName)) continue;
  const key = mapping.destinations[String(value[4])];
  if (key) mapping.activities[String(hash)] = key;
}

fs.writeFileSync(MAP_FILE, JSON.stringify(mapping, null, 2) + "\n", "utf8");

const readme = [
  "Загрузка арта в Discord",
  "",
  "1. Откройте https://discord.com/developers/applications/1576355386972180692/rich-presence/assets",
  "2. Загрузите все файлы из этой папки (можно выделить всё и перетащить).",
  "3. Ключ ассета = имя файла без расширения (portal сам приводит к нижнему регистру).",
  "4. Перезапустите приложение — оно само увидит ассеты и начнёт их использовать.",
  "",
  "Файлов: " + downloaded.length,
  "",
  ...downloaded.map((row) => `${path.basename(row.file)}  —  ${row.label}`),
].join("\n");
fs.writeFileSync(path.join(OUT_DIR, "КАК-ЗАГРУЗИТЬ.txt"), readme, "utf8");

console.log(`\nготово: ${downloaded.length} файлов в assets/discord`);
console.log(`маппинг: src/discord-assets.json (типов ${plan.length}, рейдов ${raidPlan.length})`);
const biggest = downloaded.sort((a, b) => b.size - a.size)[0];
console.log(`самый большой файл: ${path.basename(biggest.file)} ${Math.round(biggest.size / 1024)} КБ`);
