/**
 * Арт для карточки Discord.
 *
 * Discord не рисует внешние URL в Rich Presence, поэтому картинки загружаются
 * в приложение как Art Assets, а мы шлём ключ.
 *
 * Публичный список ассетов Discord отдаёт пустым даже когда они есть,
 * поэтому по умолчанию ключ отправляется «оптимистично» (если картинки нет —
 * Discord просто ничего не покажет). Если в настройках есть токен бота,
 * список читается авторизованно и используется для точного статуса.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_DIR } from "./config.js";

const MAP_PATH = fileURLToPath(new URL("./discord-assets.json", import.meta.url));
const TOKEN_FILE = path.join(DATA_DIR, "discord-bot-token");
const CACHE_TTL_MS = 10 * 60_000;

function readMapping() {
  try {
    const raw = JSON.parse(fs.readFileSync(MAP_PATH, "utf8").replace(/^\uFEFF/, ""));
    return {
      activities: raw.activities ?? {},
      types: raw.types ?? {},
      destinations: raw.destinations ?? {},
      orbit: raw.orbit ?? null,
      offline: raw.offline ?? null,
      generic: raw.generic ?? null,
    };
  } catch {
    return null;
  }
}

function readToken(codec) {
  try {
    const raw = fs.readFileSync(TOKEN_FILE, "utf8").trim();
    const text = codec ? codec.decode(raw) : raw;
    return text.trim();
  } catch {
    return "";
  }
}

export class DiscordAssets {
  constructor(clientId, { codec } = {}) {
    this.clientId = clientId;
    this.codec = codec;
    this.mapping = readMapping();
    this.available = null;
    this.fetchedAt = 0;
    this.pending = null;
    this.token = readToken(codec);
    this.packKeys = new Set();
    if (this.mapping) {
      for (const key of Object.values(this.mapping.activities)) this.packKeys.add(key);
      for (const key of Object.values(this.mapping.types)) this.packKeys.add(key);
      for (const key of Object.values(this.mapping.destinations)) this.packKeys.add(key);
      for (const key of [this.mapping.orbit, this.mapping.offline, this.mapping.generic]) {
        if (key) this.packKeys.add(key);
      }
    }
  }

  get hasToken() {
    return Boolean(this.token);
  }

  get total() {
    return this.packKeys.size;
  }

  get loaded() {
    if (!this.available) return 0;
    let count = 0;
    for (const key of this.available) if (this.packKeys.has(key)) count += 1;
    return count;
  }

  /** Точный статус есть только при токене: публичный список врёт. */
  get known() {
    return Boolean(this.token) && Boolean(this.available);
  }

  async refresh({ force = false } = {}) {
    if (!this.clientId || !this.token) return this.available;
    if (!force && this.available && Date.now() - this.fetchedAt < CACHE_TTL_MS) return this.available;
    if (this.pending) return this.pending;

    this.pending = (async () => {
      try {
        const response = await fetch(`https://discord.com/api/v10/applications/${this.clientId}/assets`, {
          headers: {
            Authorization: `Bot ${this.token}`,
            "User-Agent": "Destiny2RichPresence/2.0 (+https://github.com/SaberFromFate/destiny2-rich-presence)",
          },
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) return this.available;
        const list = await response.json();
        this.available = new Set(
          (Array.isArray(list) ? list : [])
            .map((item) => String(item?.key ?? item?.name ?? "").toLowerCase())
            .filter(Boolean),
        );
        this.fetchedAt = Date.now();
      } catch {
        /* офлайн — работаем с тем, что было */
      } finally {
        this.pending = null;
      }
      return this.available;
    })();

    return this.pending;
  }

  #pick(key) {
    if (!key) return null;
    const normalized = String(key).toLowerCase();
    // Список неизвестен — отправляем ключ, пусть Discord сам решает.
    if (!this.available) return normalized;
    return this.available.has(normalized) ? normalized : null;
  }

  /** Ключ ассета для текущего состояния или null. */
  resolve({ hash, typeHash, destinationHash, status }) {
    if (!this.mapping) return null;

    if (status === "orbit") return this.#pick(this.mapping.orbit) ?? this.#pick(this.mapping.generic);
    if (status === "offline") return this.#pick(this.mapping.offline) ?? this.#pick(this.mapping.generic);

    // 1) конкретная активность, 2) тип, 3) локация, 4) общий арт
    const byActivity = hash ? this.#pick(this.mapping.activities[String(hash)]) : null;
    if (byActivity) return byActivity;

    const byType = typeHash ? this.#pick(this.mapping.types[String(typeHash)]) : null;
    if (byType) return byType;

    const byDestination = destinationHash ? this.#pick(this.mapping.destinations[String(destinationHash)]) : null;
    if (byDestination) return byDestination;

    return this.#pick(this.mapping.generic);
  }
}
