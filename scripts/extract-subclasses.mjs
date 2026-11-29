/**
 * Одноразовый генератор src/subclasses.js.
 * Скачивает локализованные таблицы предметов (en + ru) и вытаскивает
 * названия подклассов — их немного, поэтому кладём словарь прямо в код.
 *
 *   node scripts/extract-subclasses.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const API_KEY = process.argv[2] ?? process.env.D2RP_BUNGIE_API_KEY;
const SUBCLASS_BUCKET = 3284755031;

if (!API_KEY) {
  console.error("Нужен API-ключ: node scripts/extract-subclasses.mjs <key>");
  process.exit(1);
}

const manifest = await (await fetch("https://www.bungie.net/Platform/Destiny2/Manifest/", {
  headers: { "X-API-Key": API_KEY },
})).json();

async function loadItems(language) {
  const rel = manifest.Response.jsonWorldComponentContentPaths[language].DestinyInventoryItemDefinition;
  const response = await fetch(`https://www.bungie.net${rel}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  console.log(`${language}: ${(buffer.length / 1048576).toFixed(0)} МБ`);
  return JSON.parse(buffer.toString("utf8"));
}

const en = await loadItems("en");
const ru = await loadItems("ru");

const EN_ELEMENTS = [
  [/^(Gunslinger|Sunbreaker|Dawnblade)$/, "solar"],
  [/^(Arcstrider|Striker|Stormcaller)$/, "arc"],
  [/^(Nightstalker|Sentinel|Voidwalker)$/, "void"],
  [/^(Revenant|Behemoth|Shadebinder)$/, "stasis"],
  [/^(Threadrunner|Berserker|Broodweaver)$/, "strand"],
  [/^Prismatic/, "prismatic"],
];

function elementOf(enName) {
  for (const [pattern, element] of EN_ELEMENTS) if (pattern.test(enName)) return element;
  return "";
}

const rows = [];
for (const [hash, item] of Object.entries(en)) {
  if (item?.inventory?.bucketTypeHash !== SUBCLASS_BUCKET) continue;
  const name = item.displayProperties?.name;
  if (!name || /^Unfocused /i.test(name)) continue;
  rows.push({
    hash,
    en: name,
    ru: ru[hash]?.displayProperties?.name ?? "",
    element: elementOf(name),
  });
}

rows.sort((a, b) => a.ru.localeCompare(b.ru, "ru"));
console.log(`подклассов: ${rows.length}`);
for (const row of rows) {
  console.log(`${row.ru.padEnd(28)} | ${row.en.padEnd(22)} | ${row.element.padEnd(9)} | ${row.hash}`);
}

const entries = rows
  .map(
    (row) =>
      `  ${row.hash}: { ru: ${JSON.stringify(row.ru)}, en: ${JSON.stringify(row.en)}, element: "${row.element}" },`,
  )
  .join("\n");

const content = `/**
 * Русские названия подклассов Destiny 2.
 * Сгенерировано scripts/extract-subclasses.mjs из манифеста Bungie.
 * Ключ — itemHash подкласса, поэтому перевод не зависит от языка интерфейса игры.
 */
export const SUBCLASSES = {
${entries}
};

export function subclassName(hash, fallback) {
  return SUBCLASSES[hash]?.ru || fallback || SUBCLASSES[hash]?.en || "";
}
`;

fs.writeFileSync(path.join(ROOT, "src", "subclasses.js"), content, "utf8");
console.log("записано: src/subclasses.js");
