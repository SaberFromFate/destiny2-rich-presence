/**
 * Управление арт-ассетами Discord через бота.
 *
 *   node scripts/upload-assets.mjs --list
 *   node scripts/upload-assets.mjs --test
 *   node scripts/upload-assets.mjs --upload [--prune]
 *
 * Токен берётся из data/discord-bot-token или переменной DISCORD_BOT_TOKEN.
 */
import fs from "node:fs";
import path from "node:path";
import { CONFIG_PATH, DATA_DIR } from "../src/config.js";

const APP_ID = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, "")).discordClientId;
const TOKEN_FILE = path.join(DATA_DIR, "discord-bot-token");
const PACK_DIR = path.join("assets", "discord");
const API = "https://discord.com/api/v10";

const args = new Set(process.argv.slice(2));
const flags = {
  list: args.has("--list"),
  test: args.has("--test"),
  upload: args.has("--upload"),
  prune: args.has("--prune"),
};

function readToken() {
  if (process.env.DISCORD_BOT_TOKEN) return process.env.DISCORD_BOT_TOKEN.trim();
  try {
    return fs.readFileSync(TOKEN_FILE, "utf8").trim();
  } catch {
    return "";
  }
}

const token = readToken();
if (!token) {
  console.error("Нет токена: data/discord-bot-token или DISCORD_BOT_TOKEN");
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(endpoint, { method = "GET", body, raw = false } = {}) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await fetch(`${API}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bot ${token}`,
        "User-Agent": "Destiny2RichPresence/2.0 (+https://github.com/SaberFromFate/destiny2-rich-presence)",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(120000),
    });

    if (response.status === 429) {
      const data = await response.json().catch(() => ({}));
      const wait = Math.ceil((data.retry_after ?? 1) * 1000) + 250;
      console.log(`  лимит Discord, пауза ${(wait / 1000).toFixed(1)} с`);
      await sleep(wait);
      continue;
    }

    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }

    if (!response.ok) {
      throw new Error(`${method} ${endpoint}: HTTP ${response.status} ${typeof data === "string" ? data : JSON.stringify(data)}`);
    }
    return raw ? { data, headers: response.headers } : data;
  }
  throw new Error(`не удалось выполнить ${method} ${endpoint} из-за лимитов`);
}

async function listAssets() {
  const list = await api(`/applications/${APP_ID}/assets`);
  return (Array.isArray(list) ? list : []).map((asset) => ({
    key: String(asset.key ?? ""),
    id: String(asset.asset_id ?? asset.id ?? ""),
  }));
}

async function uploadAsset(file, key) {
  const stats = fs.statSync(file);
  const ext = path.extname(file).toLowerCase();
  const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";

  const init = await api(`/applications/${APP_ID}/assets/upload`, {
    method: "POST",
    body: { filename: path.basename(file), file_size: stats.size },
  });

  const put = await fetch(init.upload_url, {
    method: "PUT",
    headers: { "Content-Type": mime, "Content-Length": String(stats.size) },
    body: fs.readFileSync(file),
  });
  if (!put.ok) throw new Error(`PUT ${init.upload_url}: HTTP ${put.status}`);

  return api(`/applications/${APP_ID}/assets`, {
    method: "POST",
    body: { key, upload_filename: init.upload_filename, visibility: "public" },
  });
}

/** Discord удаляет ассет по ключу, а не по id. */
async function deleteAsset(key) {
  try {
    await api(`/applications/${APP_ID}/assets/${encodeURIComponent(key)}`, { method: "DELETE" });
  } catch (error) {
    if (!/HTTP 404/.test(error.message)) throw error;
  }
}

const keyOf = (file) => path.basename(file, path.extname(file)).toLowerCase();

if (flags.list) {
  const assets = await listAssets();
  console.log(`ассетов в приложении: ${assets.length}`);
  for (const asset of assets.slice(0, 20)) console.log(`  ${asset.key}  (id ${asset.id})`);
  if (assets.length > 20) console.log(`  … и ещё ${assets.length - 20}`);
}

if (flags.test) {
  const file = path.join(PACK_DIR, "loc-europa.jpg");
  const key = "zz-test-delete-me";
  const created = await uploadAsset(file, key);
  console.log("создан:", JSON.stringify(created).slice(0, 160));

  const assets = await listAssets();
  const found = assets.find((asset) => asset.key === key);
  console.log("в списке:", Boolean(found), "| всего ассетов:", assets.length);

  if (found) {
    await deleteAsset(found.key);
    console.log("тестовый ассет удалён");
  }
}

if (flags.upload) {
  const files = fs
    .readdirSync(PACK_DIR)
    .filter((name) => /\.(jpg|jpeg|png|webp)$/i.test(name))
    .map((name) => path.join(PACK_DIR, name));

  const existing = new Set((await listAssets()).map((asset) => String(asset.key).toLowerCase()));
  const pending = files.filter((file) => !existing.has(keyOf(file)));

  console.log(`файлов: ${files.length}, уже загружено: ${files.length - pending.length}, к загрузке: ${pending.length}`);

  let done = 0;
  for (const file of pending) {
    const key = keyOf(file);
    try {
      await uploadAsset(file, key);
      done += 1;
      if (done % 10 === 0 || done === pending.length) console.log(`  загружено ${done}/${pending.length}`);
    } catch (error) {
      console.log(`  ошибка на ${key}: ${error.message}`);
    }
  }

  if (flags.prune) {
    const packKeys = new Set(files.map(keyOf));
    const current = await listAssets();
    const stale = current.filter((asset) => !packKeys.has(String(asset.key).toLowerCase()));
    console.log(`удаляю лишние: ${stale.length}`);
    for (const asset of stale) {
      await deleteAsset(asset.key);
      console.log(`  удалён ${asset.key}`);
    }
  }

  const total = await listAssets();
  console.log(`итого в приложении: ${total.length}`);
}
