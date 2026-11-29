/**
 * Разбор арта манифеста: сколько уникальных картинок и как они распределены.
 *
 *   node scripts/analyze-assets.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { CONFIG_PATH, DATA_DIR } from "../src/config.js";

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, ""));
const headers = { "X-API-Key": config.bungieApiKey };

const worldFile = fs.readdirSync(DATA_DIR).find((name) => name.startsWith("world-"));
const world = JSON.parse(fs.readFileSync(path.join(DATA_DIR, worldFile), "utf8"));

const typeHashes = new Set();
for (const [, value] of Object.entries(world.activities)) {
  if (value[2] && !value[2].includes("placeholder")) typeHashes.add(String(value[1]));
}

const typeNames = new Map();
for (const hash of typeHashes) {
  const response = await fetch(`https://www.bungie.net/Platform/Destiny2/Manifest/DestinyActivityTypeDefinition/${hash}/`, { headers });
  const json = await response.json();
  typeNames.set(hash, json.Response?.displayProperties?.name ?? `type ${hash}`);
}

const PRIORITY = [
  ["Рейды", ["Raid"]],
  ["Подземелья", ["Dungeon"]],
  ["Ночные охоты", ["Nightfall"]],
  ["Страйки и вангард", ["Strike", "Vanguard Op"]],
  ["Экзотические миссии", ["Exotic Mission"]],
  ["Сезонные активности", ["Seasonal Arena", "Onslaught", "The Menagerie", "The Sundial", "The Reckoning", "Forge Ignition"]],
  ["Горнило и PvP", ["The Crucible", "Trials of Osiris", "Iron Banner", "Mayhem", "Rumble", "Doubles", "Private Match", "Heavy Metal: Supremacy", "Lighthouse Simulation"]],
  ["Гамбит", ["Gambit", "Gambit Prime"]],
  ["Кампания", ["Story"]],
  ["Патруль и локации", ["Explore", "Patrol"]],
  ["Социальные зоны", ["Social"]],
  ["Прочее", []],
];

// Одна картинка может встречаться в нескольких типах — относим к старшей категории.
const images = new Map();
for (const [, value] of Object.entries(world.activities)) {
  const [, typeHash, pgcr] = value;
  if (!pgcr || pgcr.includes("placeholder")) continue;
  if (!images.has(pgcr)) images.set(pgcr, new Set());
  images.get(pgcr).add(typeNames.get(String(typeHash)) ?? "?");
}

const groupOf = (types) => {
  for (const [group, names] of PRIORITY) {
    if (!names.length) return "Прочее";
    for (const name of types) if (names.includes(name)) return group;
  }
  return "Прочее";
};

const byGroup = new Map();
const byType = new Map();
for (const [pgcr, types] of images) {
  const group = groupOf(types);
  byGroup.set(group, (byGroup.get(group) ?? 0) + 1);
  for (const type of types) byType.set(type, (byType.get(type) ?? 0) + 1);
}

const activitiesByGroup = new Map();
for (const [, value] of Object.entries(world.activities)) {
  const [, typeHash, pgcr] = value;
  if (!pgcr || pgcr.includes("placeholder")) continue;
  const group = groupOf(new Set([typeNames.get(String(typeHash)) ?? "?"]));
  activitiesByGroup.set(group, (activitiesByGroup.get(group) ?? 0) + 1);
}

const rows = [...byGroup.entries()].sort((a, b) => b[1] - a[1]);
const total = rows.reduce((sum, [, count]) => sum + count, 0);

console.log(`уникальных картинок: ${total}\n`);
console.log("| Категория | Картинок | Активностей |");
console.log("|---|---|---|");
for (const [group, count] of rows) {
  console.log(`| ${group} | ${count} | ${activitiesByGroup.get(group) ?? 0} |`);
}

console.log("\nпо типам:");
for (const [type, count] of [...byType.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`${String(count).padStart(4)}  ${type}`);
}

/* ---- сколько из этого уже лежит в паке ---- */
const mapping = JSON.parse(fs.readFileSync(path.join("src", "discord-assets.json"), "utf8"));
const packByGroup = new Map();
for (const [typeHash, key] of Object.entries(mapping.types)) {
  const name = typeNames.get(String(typeHash)) ?? "?";
  const group = groupOf(new Set([name]));
  if (!packByGroup.has(group)) packByGroup.set(group, new Set());
  packByGroup.get(group).add(key);
}
for (const key of Object.values(mapping.activities)) {
  if (!packByGroup.has("Рейды")) packByGroup.set("Рейды", new Set());
  packByGroup.get("Рейды").add(key);
}

console.log("\n| Категория | Всего картинок | В паке |");
console.log("|---|---|---|");
for (const [group, count] of rows) {
  const pack = packByGroup.get(group)?.size ?? 0;
  console.log(`| ${group} | ${count} | ${pack} |`);
}
const packTotal = [...packByGroup.values()].reduce((sum, set) => sum + set.size, 0) + 1;
console.log(`в паке всего: ${packTotal} (включая арт орбиты)`);
