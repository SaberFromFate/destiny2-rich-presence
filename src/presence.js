/**
 * Сборка объекта Rich Presence.
 * Здесь вся «типографика» карточки: две строки текста, картинки, таймер, кнопки.
 *
 * Формат полей — как у @xhayper/discord-rpc (largeImageKey и т.д.),
 * в SET_ACTIVITY он преобразуется в assets.large_image и company.
 */
import { truncate } from "./util.js";

const LINK_BUNGIE = "https://www.bungie.net/7/ru/Destiny";
const LINK_STEAM = "https://store.steampowered.com/app/1085660/Destiny_2/";

/**
 * Арт на случай орбиты: баннер эмблемы (474×96) в квадратном превью Discord
 * кадрируется в пустую середину, поэтому берём качественный ключевой арт.
 */
const ORBIT_ART = "https://cdn.cloudflare.steamstatic.com/steam/apps/1085660/library_hero.jpg";
export { ORBIT_ART };

/**
 * @param {object|null} snapshot результат getSnapshot()
 * @param {object} config
 * @param {{ sessionStart: number }} runtime
 * @returns {object|null} активность для setActivity() или null (очистить)
 */
export function buildPresence(snapshot, config, runtime = {}) {
  const { sessionStart, artKey } = runtime;
  if (!snapshot || snapshot.status === "offline" || !snapshot.guardian) {
    if (!config.showWhenOffline) return null;
    return offlinePresence(config, snapshot?.guardian, artKey);
  }

  const { guardian, subclass, activity } = snapshot;
  const light = guardian.light ? `Свет ${guardian.light}` : "";
  const subclassLine = [subclass?.name, light].filter(Boolean).join(" · ");

  if (snapshot.status === "orbit") {
    return {
      details: truncate("На орбите", 128),
      state: truncate(subclassLine || guardian.className, 128),
      assets: assets({
        large: artKey || config.orbitImage || ORBIT_ART,
        largeText: `${guardian.className} · Destiny 2`,
        // Иконку подкласса шлём только ссылкой: загруженного ассета для неё нет.
        small: artKey ? undefined : subclass?.icon,
        smallText: subclass?.name,
      }),
      detailsUrl: config.profileUrl || undefined,
      buttons: buttons(config),
      instance: false,
    };
  }

  const startedAt = normalizeTimestamp(activity?.startedAt, sessionStart);
  return {
    details: truncate(activity?.name || "В игре", 128),
    state: truncate(subclassLine || guardian.className, 128),
    startTimestamp: startedAt,
    assets: assets({
      large: artKey || activity?.image || config.orbitImage || ORBIT_ART,
      largeText: [activity?.typeName, "Destiny 2"].filter(Boolean).join(" · "),
      small: artKey ? undefined : subclass?.icon || guardian.emblemPath,
      smallText: subclass?.name || guardian.className,
    }),
    detailsUrl: config.profileUrl || undefined,
    buttons: buttons(config),
    instance: true,
  };
}

function offlinePresence(config, guardian, artKey) {
  const art = artKey || config.offlineImage || ORBIT_ART;
  return {
    details: truncate(config.offlineDetails || "Вне игры", 128),
    state: truncate(config.offlineState || "Destiny 2", 128),
    assets: assets({
      large: art,
      largeText: "Destiny 2",
    }),
    detailsUrl: config.profileUrl || undefined,
  };
}

/** Разворачиваем короткие имена в поля библиотеки, не оставляя пустых ключей. */
function assets({ large, largeText, small, smallText }) {
  const out = {};
  if (large) {
    out.largeImageKey = large;
    if (largeText) out.largeImageText = truncate(largeText, 128);
  }
  if (small) {
    out.smallImageKey = small;
    if (smallText) out.smallImageText = truncate(smallText, 128);
  }
  return out;
}

function buttons(config) {
  if (!config.buttons) return undefined;
  const list = [];
  if (config.profileUrl) list.push({ label: "Профиль стража", url: config.profileUrl });
  list.push({ label: "Bungie.net", url: LINK_BUNGIE });
  if (list.length < 2) list.push({ label: "Destiny 2 в Steam", url: LINK_STEAM });
  return list.slice(0, 2);
}

/** Discord ждёт метку времени в миллисекундах; защищаемся от мусорных дат. */
function normalizeTimestamp(startedAt, fallback) {
  const now = Date.now();
  const start = Number(startedAt) || 0;
  if (start > 0 && start <= now + 60_000 && now - start < 12 * 3600_000) {
    return start;
  }
  return fallback;
}
