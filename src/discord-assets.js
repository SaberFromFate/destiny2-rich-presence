/**
 * Арт для карточки Discord.
 *
 * Discord не рисует внешние URL в Rich Presence (для этого нужен токен бота,
 * которого у клиента нет), поэтому арт загружается в приложение как Art Assets,
 * а мы шлём ключ. Список загруженного читается публичным эндпоинтом — без токена.
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const MAP_PATH = fileURLToPath(new URL("./discord-assets.json", import.meta.url));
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

export class DiscordAssets {
  constructor(clientId) {
    this.clientId = clientId;
    this.mapping = readMapping();
    this.available = null;
    this.fetchedAt = 0;
    this.pending = null;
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

  get total() {
    return this.packKeys.size;
  }

  get loaded() {
    if (!this.available) return 0;
    let count = 0;
    for (const key of this.available) if (this.packKeys.has(key)) count += 1;
    return count;
  }

  /** Список уже получен — статус можно показывать точно. */
  get known() {
    return Boolean(this.available);
  }

  async refresh({ force = false } = {}) {
    if (!this.clientId) return this.available;
    if (!force && this.available && Date.now() - this.fetchedAt < CACHE_TTL_MS) return this.available;
    if (this.pending) return this.pending;

    this.pending = (async () => {
      try {
        const response = await fetch(`https://discord.com/api/v10/oauth2/applications/${this.clientId}/assets`, {
          headers: { "User-Agent": "Destiny2RichPresence/2.0 (+https://github.com/SaberFromFate/destiny2-rich-presence)" },
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) return this.available;
        const list = await response.json();
        this.available = new Set(
          (Array.isArray(list) ? list : [])
            .map((item) => String(item?.name ?? item?.key ?? "").toLowerCase())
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
