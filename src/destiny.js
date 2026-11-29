/**
 * Логика Destiny 2: из ответа GetProfile собираем «снимок» состояния стража.
 * Никаких предположений о хешах, кроме стабильных констант игры.
 */
import { bungieImage, parseDate } from "./util.js";
import { SUBCLASSES } from "./subclasses.js";

export const ORBIT_ACTIVITY = 82913930;
const SUBCLASS_BUCKET = 3284755031;
const EMBLEM_BUCKET = 4274335291;

export const CLASS_NAMES = { 0: "Титан", 1: "Охотник", 2: "Колдун" };

/** defaultDamageType -> ключ стихии (для оформления и подписей). */
const ELEMENTS = {
  2: { key: "arc", label: "Дуга" },
  3: { key: "solar", label: "Солнце" },
  4: { key: "void", label: "Пустота" },
  6: { key: "stasis", label: "Стазис" },
  7: { key: "strand", label: "Нить" },
  8: { key: "prismatic", label: "Призма" },
  9: { key: "prismatic", label: "Призма" },
};

const ELEMENT_BY_KEY = Object.fromEntries(Object.values(ELEMENTS).map((element) => [element.key, element]));

/**
 * @param {{ bungie: import('./bungie.js').BungieClient, defs: import('./defs.js').Definitions, membership: object }} ctx
 */
export async function getSnapshot({ bungie, defs, membership }) {
  const profile = await bungie.getProfile(membership.membershipType, membership.membershipId);
  if (!profile?.characters?.data) {
    throw new Error("Bungie не вернул персонажей — профиль пуст или закрыт.");
  }

  const characters = profile.characters.data;
  const activities = profile.characterActivities?.data ?? {};
  const equipment = profile.characterEquipment?.data ?? {};

  const choice = pickCharacter(characters, activities);
  if (!choice) throw new Error("В профиле нет персонажей Destiny 2.");

  const character = characters[choice.id];
  const activityData = activities[choice.id] ?? {};
  const items = equipment[choice.id]?.items ?? [];

  const armor = await Promise.all([
    subclassOf(items, defs),
    emblemOf(items, defs),
  ]);
  const [subclass, emblem] = armor;

  const snapshot = {
    status: "offline",
    membership,
    guardian: {
      id: choice.id,
      classType: character.classType ?? 0,
      className: CLASS_NAMES[character.classType] ?? "Страж",
      light: character.light ?? 0,
      emblemPath: bungieImage(character.emblemPath),
      emblemBackground: bungieImage(character.emblemBackgroundPath),
      lastPlayed: parseDate(character.dateLastPlayed),
      emblem,
    },
    subclass,
    activity: null,
    fetchedAt: Date.now(),
  };

  const activityHash = activityData.currentActivityHash ?? 0;
  if (!activityHash) {
    // Экран выбора персонажа тоже отдаёт 0 — если профиль трогали только что, считаем «в игре».
    const lastSeen = Math.max(parseDate(profile.profile?.data?.dateLastPlayed), snapshot.guardian.lastPlayed);
    snapshot.status = Date.now() - lastSeen < 10 * 60_000 ? "orbit" : "offline";
    return snapshot;
  }

  const def = await defs.activity(activityHash);

  // Орбита — служебная активность без названия.
  if (activityHash === ORBIT_ACTIVITY || (def && !def.name)) {
    snapshot.status = "orbit";
    return snapshot;
  }

  const typeDef = def?.activityTypeHash ? await defs.activityType(def.activityTypeHash) : null;
  const startedAt = parseDate(activityData.dateActivityStarted);

  snapshot.status = "activity";
  snapshot.activity = {
    hash: activityHash,
    name: def?.name || "Неизвестная активность",
    typeName: typeDef?.name || "",
    typeHash: def?.activityTypeHash ?? 0,
    destinationHash: def?.destinationHash ?? 0,
    image: bungieImage(def?.pgcrImage) || snapshot.guardian.emblemBackground,
    icon: bungieImage(def?.icon),
    modeType: activityData.currentActivityModeType ?? 0,
    startedAt: startedAt || snapshot.fetchedAt,
  };
  return snapshot;
}

/** Выбираем персонажа, за которого сейчас играют (или играли последним). */
function pickCharacter(characters, activities) {
  const entries = Object.entries(characters).map(([id, character]) => ({
    id,
    lastPlayed: parseDate(character.dateLastPlayed),
    activity: activities[id] ?? {},
  }));
  if (!entries.length) return null;

  const inActivity = entries
    .filter(({ activity }) => activity.currentActivityHash && activity.currentActivityHash !== ORBIT_ACTIVITY)
    .sort((a, b) => parseDate(b.activity.dateActivityStarted) - parseDate(a.activity.dateActivityStarted));
  if (inActivity.length) return inActivity[0];

  const inOrbit = entries
    .filter(({ activity }) => activity.currentActivityHash === ORBIT_ACTIVITY)
    .sort((a, b) => b.lastPlayed - a.lastPlayed);
  if (inOrbit.length) return inOrbit[0];

  return entries.sort((a, b) => b.lastPlayed - a.lastPlayed)[0];
}

async function subclassOf(items, defs) {
  const equipped = items.find((item) => item.bucketHash === SUBCLASS_BUCKET);
  if (!equipped) return null;
  const def = await defs.item(equipped.itemHash);
  const known = SUBCLASSES[equipped.itemHash];
  const name = known?.ru || def?.name || "Подкласс";
  const element =
    (known?.element ? ELEMENT_BY_KEY[known.element] : null) ??
    ELEMENTS[def?.defaultDamageType] ??
    elementByName(def?.name ?? "");

  // Иконку берём из определения; если его не удалось получить — не страшно.
  return {
    hash: equipped.itemHash,
    name,
    icon: bungieImage(def?.icon),
    element,
  };
}

async function emblemOf(items, defs) {
  const equipped = items.find((item) => item.bucketHash === EMBLEM_BUCKET);
  if (!equipped) return null;
  const def = await defs.item(equipped.itemHash);
  if (!def) return null;
  // Название эмблемы есть только на английском (эндпоинт не локализуется),
  // поэтому для других языков ограничиваемся самой эмблемой.
  const name = defs.client?.language === "en" ? def.name || "" : "";
  return { name, icon: bungieImage(def.icon) };
}

const NAME_ELEMENTS = [
  [/gunslinger|sunbreaker|dawnblade|стрелок|солнечн|sun/i, ELEMENTS[3]],
  [/arcstrider|striker|stormcaller|arc|дуг/i, ELEMENTS[2]],
  [/nightstalker|sentinel|voidwalker|void|пустот/i, ELEMENTS[4]],
  [/revenant|behemoth|shadebinder|stasis|стазис|жнец/i, ELEMENTS[6]],
  [/threadrunner|berserker|broodweaver|strand|нит/i, ELEMENTS[7]],
  [/prismatic|призм/i, ELEMENTS[8]],
];

function elementByName(name = "") {
  for (const [pattern, element] of NAME_ELEMENTS) {
    if (pattern.test(name)) return element;
  }
  return null;
}
