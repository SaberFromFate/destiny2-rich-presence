/**
 * Арт для карточки Discord.
 *
 * Discord не рисует внешние URL в RPC (нужен токен бота для их проксирования),
 * поэтому картинки загружаются в приложение как Art Assets, а мы шлём ключ.
 * Наличие ключей проверяем публичным списком ассетов приложения.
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
  }

  get total() {
    if (!this.mapping) return 0;
    const keys = new Set([
      ...Object.values(this.mapping.activities),
      ...Object.values(this.mapping.types),
      ...Object.values(this.mapping.destinations),
      this.mapping.orbit,
      this.mapping.offline,
      this.mapping.generic,
    ]);
    keys.delete(null);
    return keys.size;
  }

  get loaded() {
    if (!this.available) return 0;
    let count = 0;
    for (const key of this.available) {
      if (this.#isPackKey(key)) count += 1;
    }
    return count;
  }

  get ready() {
    return Boolean(this.available && this.available.size > 0);
  }

  #isPackKey(key) {
    if (!this.mapping) return false;
    return (
      Object.values(this.mapping.activities).includes(key) ||
      Object.values(this.mapping.types).includes(key) ||
      Object.values(this.mapping.destinations).includes(key) ||
      key === this.mapping.orbit ||
      key === this.mapping.offline ||
      key === this.mapping.generic
    );
  }

  /** Публичный список ассетов приложения — авторизация не нужна. */
  async refresh({ force = false } = {}) {
    if (!this.clientId) return this.available;
    if (!force && this.available && Date.now() - this.fetchedAt < CACHE_TTL_MS) return this.available;
    if (this.pending) return this.pending;

    this.pending = (async () => {
      try {
        const response = await fetch(`https://discord.com/api/v9/oauth2/applications/${this.clientId}/assets`, {
          headers: { "User-Agent": "Destiny2RichPresence/2.0 (+https://github.com/SaberFromFate/destiny2-rich-presence)" },
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) return this.available;
        const list = await response.json();
        this.available = new Set(
          (Array.isArray(list) ? list : []).map((item) => String(item?.name ?? "").toLowerCase()).filter(Boolean),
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
    if (!this.available) return null;
    return this.available.has(String(key).toLowerCase()) ? String(key).toLowerCase() : null;
  }

  /** Ключ ассета для текущего состояния или null, если арт не загружен. */
  resolve({ hash, typeHash, destinationHash, status }) {
    if (!this.mapping || !this.available) return null;

    if (status === "orbit") return this.#pick(this.mapping.orbit) ?? this.#pick(this.mapping.generic);
    if (status === "offline") return this.#pick(this.mapping.offline) ?? this.#pick(this.mapping.generic);

    // 1) конкретная активность (рейды), 2) локация, 3) тип активности
    const byActivity = hash ? this.#pick(this.mapping.activities[String(hash)]) : null;
    if (byActivity) return byActivity;

    const byDestination = destinationHash ? this.#pick(this.mapping.destinations[String(destinationHash)]) : null;
    if (byDestination) return byDestination;

    const byType = typeHash ? this.#pick(this.mapping.types[String(typeHash)]) : null;
    if (byType) return byType;

    return this.#pick(this.mapping.generic);
  }
}
