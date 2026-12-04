/**
 * Сборка объекта Rich Presence.
 * Здесь вся «типографика» карточки: две строки текста, картинки, таймер, кнопки.
 *
 * Поля ассетов — сразу в нативном формате Discord (assets.large_image),
 * rpc.js отправляет их в SET_ACTIVITY без промежуточной нормализации.
 */
import { truncate } from "./util.js";

const LINK_BUNGIE = "https://www.bungie.net/7/ru/Destiny";
const LINK_STEAM = "https://store.steampowered.com/app/1085660/Destiny_2/";

const RAID_TYPE = 2043403989;
const DUNGEON_TYPE = 608898761;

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
  const { sessionStart, artKey, joinUrl } = runtime;
  // Игрок вышел из Destiny 2 — присутствие снимается полностью, а не «Вне игры».
  if (!snapshot || snapshot.status === "offline" || !snapshot.guardian) return null;

  const { guardian, subclass, activity, fireteam, maxFireteam, stage } = snapshot;
  // Таймер игры, а не отдельной активности: показывается на всех карточках,
  // чтобы при смене активности и выходе на орбиту он не пропадал и не начинался
  // заново до закрытия Destiny 2.
  const sessionTimestamp = normalizeSessionTimestamp(sessionStart);
  const light = guardian.light ? `Свет ${guardian.light}` : "";
  const capacity = fireteam > 0 && maxFireteam > 0 ? `${fireteam}/${maxFireteam}` : fireteam > 0 ? String(fireteam) : "";
  const group = capacity ? `Боевая группа ${capacity}` : "";
  const stateLine = [subclass?.name, light, group].filter(Boolean).join(" · ");

  if (snapshot.status === "characterSelect") {
    return {
      name: "Destiny 2",
      details: truncate("Выбирает персонажа", 128),
      state: truncate(guardian.className, 128),
      assets: assets({
        large: config.orbitImage || ORBIT_ART,
        largeText: `${guardian.className} · Destiny 2`,
        small: subclass?.icon || guardian.emblemPath,
        smallText: subclass?.name || guardian.className,
      }),
      detailsUrl: config.profileUrl || undefined,
      buttons: buttons(config),
      startTimestamp: sessionTimestamp,
      instance: false,
    };
  }

  if (snapshot.status === "orbit") {
    return {
      name: "Destiny 2",
      details: truncate("На орбите", 128),
      state: truncate(stateLine || guardian.className, 128),
      assets: assets({
        large: artKey || config.orbitImage || ORBIT_ART,
        largeText: `${guardian.className} · Destiny 2`,
        // Иконка подкласса идёт всегда, даже если основной арт — ключ Discord.
        small: subclass?.icon || guardian.emblemPath,
        smallText: subclass?.name || guardian.className,
      }),
      detailsUrl: config.profileUrl || undefined,
      buttons: buttons(config, joinUrl),
      startTimestamp: sessionTimestamp,
      instance: false,
    };
  }

  // Таймер идёт от запуска игры, а не от начала текущей активности:
  // при смене активности и возврате на орбиту он не сбрасывается.
  const startedAt = sessionTimestamp ?? normalizeTimestamp(activity?.startedAt, Date.now());
  const activityName = activity?.name || "В игре";
  const isRaidLike = [RAID_TYPE, DUNGEON_TYPE].includes(Number(activity?.typeHash));
  const details = [
    activityName,
    isRaidLike ? activity?.typeName : "",
    stage ? `Этап ${stage.index}/${stage.total}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    name: "Destiny 2",
    details: truncate(details, 128),
    state: truncate(stateLine || guardian.className, 128),
    startTimestamp: startedAt,
    assets: assets({
      large: artKey || activity?.image || config.orbitImage || ORBIT_ART,
      largeText: [activity?.typeName, "Destiny 2"].filter(Boolean).join(" · "),
      small: subclass?.icon || guardian.emblemPath,
      smallText: subclass?.name || guardian.className,
    }),
    detailsUrl: config.profileUrl || undefined,
    buttons: buttons(config, joinUrl),
    instance: true,
  };
}

/** Разворачиваем короткие имена в поля Discord, не оставляя пустых ключей. */
function assets({ large, largeText, small, smallText }) {
  const out = {};
  if (large) {
    out.large_image = large;
    if (largeText) out.large_text = truncate(largeText, 128);
  }
  if (small) {
    out.small_image = small;
    if (smallText) out.small_text = truncate(smallText, 128);
  }
  return out;
}

function buttons(config, joinUrl) {
  const list = [];
  // Кнопка открывает steam://rungame с кодом отряда — у зрителя не должно
  // быть установлено это приложение, достаточно Destiny 2 в Steam.
  // Она не зависит от переключателя обычных кнопок.
  if (config.joinButton !== false && joinUrl) {
    list.push({ label: "Присоединиться", url: joinUrl });
  }
  if (config.buttons) {
    if (config.profileUrl) list.push({ label: "Профиль стража", url: config.profileUrl });
    else list.push({ label: "Bungie.net", url: LINK_BUNGIE });
    if (list.length < 2) list.push({ label: "Destiny 2 в Steam", url: LINK_STEAM });
  }
  return list.length ? list.slice(0, 2) : undefined;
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

/**
 * Время запуска игры: длинная сессия может идти больше 12 часов, поэтому
 * ограничение «не старше 12 часов» здесь не применяем — только отсекаем
 * метку из будущего и мусор.
 */
function normalizeSessionTimestamp(startedAt) {
  const start = Number(startedAt) || 0;
  if (start > 0 && start <= Date.now() + 60_000) return start;
  return undefined;
}
