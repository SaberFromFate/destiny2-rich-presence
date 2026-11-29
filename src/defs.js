/**
 * Кэш определений манифеста: активности (из локализованной таблицы),
 * предметы и типы активностей (точечными запросами).
 */
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, ensureDataDir } from "./config.js";
import { WorldContent } from "./world.js";

const CACHE_FILE = path.join(DATA_DIR, "definitions.json");
const SAVE_DELAY_MS = 1500;
/** Версия формата кэша: старые записи без новых полей перечитываем заново. */
const CACHE_SCHEMA = 2;

/** Оставляем только поля, которые реально нужны присутствию. */
function trim(entityType, definition) {
  if (!definition) return null;
  const out = {
    name: definition.displayProperties?.name ?? "",
    description: definition.displayProperties?.description ?? "",
    icon: definition.displayProperties?.icon ?? "",
  };
  if (entityType === "DestinyActivityDefinition") {
    out.activityTypeHash = definition.activityTypeHash ?? 0;
    out.pgcrImage = definition.pgcrImage ?? "";
    out.isPlaylist = Boolean(definition.isPlaylist);
    out.matchmaking = Boolean(definition.matchmaking?.isMatchmade);
    out.maxParty = definition.matchmaking?.maxParty ?? 0;
    out.maxPlayers = definition.matchmaking?.maxPlayers ?? 0;
    out.destinationHash = definition.destinationHash ?? 0;
  }
  if (entityType === "DestinyInventoryItemDefinition") {
    out.defaultDamageType = definition.defaultDamageType ?? 0;
    out.itemType = definition.itemType ?? 0;
    out.bucketTypeHash = definition.inventory?.bucketTypeHash ?? 0;
  }
  return out;
}

export class Definitions {
  constructor(client, { log = () => {} } = {}) {
    this.client = client;
    this.log = log;
    this.data = { version: null, language: null, entities: {} };
    this.inflight = new Map();
    this.failures = new Map();
    this.saveTimer = null;
    this.world = new WorldContent(client, { log });
  }

  async init() {
    ensureDataDir();
    try {
      const raw = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8").replace(/^\uFEFF/, ""));
      if (raw && typeof raw.entities === "object") {
        this.data = raw;
        // Старый кэш не знает про maxPlayers — перечитаем определения по мере надобности.
        if (raw.schema !== CACHE_SCHEMA) this.data.entities = {};
      }
    } catch {
      /* кэша ещё нет — это нормально */
    }
    this.data.schema = CACHE_SCHEMA;

    let manifest = null;
    try {
      manifest = await this.client.getManifest();
      const version = manifest?.version ?? "unknown";
      // Новая версия манифеста — старый кэш определений может врать.
      if (this.data.version && this.data.version !== version) this.data.entities = {};
      this.data.version = version;
    } catch (error) {
      this.data.version = this.data.version ?? "unknown";
      this.log(`Манифест недоступен: ${error.message}`);
    }
    if (this.data.language !== this.client.language) {
      this.data.entities = {};
      this.data.language = this.client.language;
    }
    this.scheduleSave();

    if (manifest) {
      try {
        await this.world.load(manifest);
      } catch (error) {
        this.log(`Локализованные названия недоступны: ${error.message}`);
      }
    }
  }

  /** Принудительно сбросить кэш (например, после обновления игры). */
  reset() {
    this.data.entities = {};
    this.scheduleSave();
  }

  async entity(entityType, hash) {
    if (!hash) return null;
    const key = `${entityType}:${hash}`;
    const cached = this.data.entities[key];
    if (cached) return cached;

    // Недавняя неудача — не долбим API повторно каждые 25 секунд.
    const failedAt = this.failures.get(key) ?? 0;
    if (failedAt && Date.now() - failedAt < 60_000) return null;

    if (this.inflight.has(key)) return this.inflight.get(key);

    const promise = this.client
      .getDefinition(entityType, hash)
      .then((definition) => {
        const trimmed = trim(entityType, definition);
        this.data.entities[key] = trimmed;
        this.failures.delete(key);
        this.scheduleSave();
        return trimmed;
      })
      .catch(() => {
        this.failures.set(key, Date.now());
        return null;
      })
      .finally(() => this.inflight.delete(key));

    this.inflight.set(key, promise);
    return promise;
  }

  async activity(hash) {
    const fromWorld = this.world.has(hash) ? this.world.activity(hash) : null;
    if (fromWorld) return fromWorld;
    return this.entity("DestinyActivityDefinition", hash);
  }

  item(hash) {
    return this.entity("DestinyInventoryItemDefinition", hash);
  }

  async activityType(hash) {
    if (!hash) return null;
    const fromWorld = this.world.activityType(hash);
    if (fromWorld) return fromWorld;
    const cached = this.data.entities[`DestinyActivityTypeDefinition:${hash}`];
    if (cached) return cached;
    const key = `DestinyActivityTypeDefinition:${hash}`;
    if (this.inflight.has(key)) return this.inflight.get(key);
    const promise = this.client
      .getDefinition("DestinyActivityTypeDefinition", hash)
      .then((definition) => {
        const trimmed = { name: definition?.displayProperties?.name ?? "" };
        this.data.entities[key] = trimmed;
        this.scheduleSave();
        return trimmed;
      })
      .catch(() => null)
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  flush() {
    try {
      ensureDataDir();
      fs.writeFileSync(CACHE_FILE, JSON.stringify(this.data), "utf8");
    } catch {
      /* не критично, просто потеряем кэш */
    }
  }
}
