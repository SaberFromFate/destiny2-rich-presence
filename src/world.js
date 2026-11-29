/**
 * Локализованный «мир» из манифеста: названия активностей и их типов.
 *
 * Эндпоинт одиночных определений Bungie игнорирует язык, поэтому для русского
 * (и любого другого) интерфейса один раз скачиваем таблицу активностей
 * из языковой ветки манифеста и складываем компактный кэш.
 */
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, ensureDataDir } from "./config.js";

const ACTIVITY_TABLE = "DestinyActivityDefinition";
const TYPE_TABLE = "DestinyActivityTypeDefinition";
/** Версия формата кэша: меняем, когда добавляем поля в строки активностей. */
const CACHE_SCHEMA = 4;

export class WorldContent {
  constructor(client, { log = () => {} } = {}) {
    this.client = client;
    this.log = log;
    this.activities = new Map();
    this.types = new Map();
    this.ready = false;
    this.version = "";
    this.language = "";
  }

  get cachePath() {
    const safe = String(this.version).replace(/[^\w.-]+/g, "_");
    return path.join(DATA_DIR, `world-${this.language}-${safe}.json`);
  }

  has(hash) {
    return this.activities.has(Number(hash));
  }

  /** @param {{version: string, jsonWorldComponentContentPaths: Record<string, any>}} manifest */
  async load(manifest) {
    const language = this.client.language;
    const paths = manifest?.jsonWorldComponentContentPaths?.[language];
    if (!paths) throw new Error(`манифест не содержит язык «${language}»`);

    this.version = manifest.version ?? "unknown";
    this.language = language;

    if (this.#readCache()) {
      this.log(`Названия активностей из кэша (${this.activities.size})`);
      return;
    }

    this.log(`Скачиваю названия активностей (${language}), это один раз…`);
    const [activityRows, typeRows] = await Promise.all([
      this.#download(paths[ACTIVITY_TABLE]),
      this.#download(paths[TYPE_TABLE]),
    ]);

    for (const [hash, def] of Object.entries(activityRows)) {
      const name = def?.displayProperties?.name ?? "";
      this.activities.set(Number(hash), {
        name,
        activityTypeHash: def?.activityTypeHash ?? 0,
        pgcrImage: def?.pgcrImage ?? "",
        icon: def?.displayProperties?.icon ?? "",
        isPlaylist: Boolean(def?.isPlaylist),
        destinationHash: def?.destinationHash ?? 0,
        maxPlayers: def?.matchmaking?.maxPlayers ?? 0,
      });
    }

    for (const [hash, def] of Object.entries(typeRows)) {
      this.types.set(Number(hash), { name: def?.displayProperties?.name ?? "" });
    }

    this.ready = this.activities.size > 0;
    this.log(`Названия активностей загружены: ${this.activities.size}`);
    this.#writeCache();
  }

  activity(hash) {
    const def = this.activities.get(Number(hash));
    if (!def) return null;
    return def;
  }

  activityType(hash) {
    const def = this.types.get(Number(hash));
    if (!def) return null;
    return def;
  }

  async #download(relativePath) {
    if (!relativePath) return {};
    const url = `https://www.bungie.net${relativePath}`;
    const response = await fetch(url, {
      headers: { "X-API-Key": this.client.apiKey },
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} при загрузке ${ACTIVITY_TABLE}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    return JSON.parse(buffer.toString("utf8"));
  }

  #readCache() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.cachePath, "utf8"));
      if (raw.schema !== CACHE_SCHEMA || raw.language !== this.language) return false;
      for (const [hash, value] of Object.entries(raw.activities ?? {})) {
        const [name, activityTypeHash, pgcrImage, isPlaylist, destinationHash, icon, maxPlayers] = value;
        this.activities.set(Number(hash), {
          name,
          activityTypeHash,
          pgcrImage,
          icon: icon ?? "",
          isPlaylist: Boolean(isPlaylist),
          destinationHash,
          maxPlayers: maxPlayers ?? 0,
        });
      }
      for (const [hash, name] of Object.entries(raw.types ?? {})) {
        this.types.set(Number(hash), { name });
      }
      this.ready = this.activities.size > 0;
      return this.ready;
    } catch {
      return false;
    }
  }

  #writeCache() {
    try {
      ensureDataDir();
      const activities = {};
      for (const [hash, def] of this.activities) {
        activities[hash] = [
          def.name,
          def.activityTypeHash,
          def.pgcrImage,
          def.isPlaylist ? 1 : 0,
          def.destinationHash,
          def.icon,
          def.maxPlayers
        ];
      }
      const types = {};
      for (const [hash, def] of this.types) types[hash] = def.name;
      fs.writeFileSync(
        this.cachePath,
        JSON.stringify({
          schema: CACHE_SCHEMA,
          version: this.version,
          language: this.language,
          activities,
          types,
        }),
        "utf8",
      );
      this.#pruneOldCaches();
    } catch {
      /* кэш не критичен */
    }
  }

  /** Оставляем только кэш текущей версии, чтобы папка не разрасталась. */
  #pruneOldCaches() {
    try {
      const keep = path.basename(this.cachePath);
      for (const file of fs.readdirSync(DATA_DIR)) {
        if (file.startsWith("world-") && file !== keep) fs.unlinkSync(path.join(DATA_DIR, file));
      }
    } catch {
      /* ignore */
    }
  }
}
