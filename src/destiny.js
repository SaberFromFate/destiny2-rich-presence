/**
 * Логика Destiny 2: из ответа GetProfile собираем «снимок» состояния стража.
 * Никаких предположений о хешах, кроме стабильных констант игры.
 */
import { bungieImage, parseDate } from "./util.js";
import { SUBCLASSES } from "./subclasses.js";

export const ORBIT_ACTIVITY = 82913930;
const SUBCLASS_BUCKET = 3284755031;
const EMBLEM_BUCKET = 4274335291;
const RAID_TYPE = 2043403989;
const DUNGEON_TYPE = 608898761;
/** Флаг DestinyPartyMemberStates: участник состоит в боевой группе. */
const FIRETEAM_MEMBER = 1;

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
  const progressions = profile.characterProgressions?.data ?? {};
  const transitory = profile.profileTransitoryData?.data ?? null;
  const team = teamInfo(transitory);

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
    stage: null,
    fireteam: team.party,
    maxFireteam: 0,
    fetchedAt: Date.now(),
  };

  const activityHash = activityData.currentActivityHash ?? 0;
  if (!activityHash) {
    // Игра закрыта или открыт экран выбора персонажа: Bungie отдаёт 0.
    // Присутствие в этом состоянии не показываем совсем.
    snapshot.status = "offline";
    return snapshot;
  }

  const def = await defs.activity(activityHash);

  // Орбита — служебная активность без названия.
  if (activityHash === ORBIT_ACTIVITY || (def && !def.name)) {
    snapshot.status = "orbit";
    // Вне активности действует обычный лимит отряда — 6 стражей.
    snapshot.maxFireteam = 6;
    return snapshot;
  }

  const typeDef = def?.activityTypeHash ? await defs.activityType(def.activityTypeHash) : null;
  const startedAt = parseDate(activityData.dateActivityStarted);

  // Этап рейда/подземелья: Bungie отдаёт прогресс фаз только для рейдов,
  // у подземелий живого компонента нет — там останется только тип.
  if (def?.activityTypeHash === RAID_TYPE || def?.activityTypeHash === DUNGEON_TYPE) {
    snapshot.stage = await stageOf({
      milestones: progressions[choice.id]?.milestones,
      activityHash,
      activityName: def?.name ?? "",
      defs,
    });
  }

  snapshot.status = "activity";
  // numberOfPlayers считает всю команду, включая стражей из подбора игроков.
  snapshot.fireteam = Math.max(snapshot.fireteam, team.players);
  snapshot.maxFireteam = teamLimit(activityData.currentActivityModeType, def, snapshot.fireteam);
  // В социальных зонах numberOfPlayers может считать всю инстанцию, а не отряд.
  snapshot.fireteam = Math.min(snapshot.fireteam, snapshot.maxFireteam);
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

/**
 * Лимит команды по режиму активности. maxPlayers/maxParty из манифеста
 * для некоторых миссий завышены (у «Осквернённой» maxPlayers = 9), поэтому
 * для известных режимов берём реальный размер команды.
 */
const TEAM_LIMIT_BY_MODE = {
  2: 3, // Сюжет
  3: 3, // Налёт
  4: 6, // Рейд
  5: 6, // PvP
  6: 3, // Патруль
  7: 3, // PvE-плейлист
  16: 3, // Сумрачный налет
  17: 3,
  18: 3,
  46: 3,
  47: 3,
  63: 4, // Гамбит
  82: 3, // Подземелье
};

function teamLimit(modeType, def, size) {
  const known = TEAM_LIMIT_BY_MODE[Number(modeType)] || 0;
  const fallback = Number(def?.maxPlayers) || Number(def?.maxParty) || 0;
  return Math.max(known || fallback, size);
}

/**
 * Размер боевой группы из transitory-компонента.
 * party — собранный отряд (partyMembers), players — вся команда в активности,
 * включая стражей из подбора игроков (numberOfPlayers).
 */
function teamInfo(transitory) {
  const party = Array.isArray(transitory?.partyMembers) ? transitory.partyMembers : [];
  const members = party.filter((member) => (Number(member?.status) & FIRETEAM_MEMBER) !== 0);
  return {
    party: members.length,
    players: Number(transitory?.currentActivity?.numberOfPlayers) || 0,
  };
}

/**
 * Номер текущего этапа по прогрессу фаз рейда.
 * Порядок фаз в манифесте совпадает с порядком энкаунтеров, а complete —
 * чекпоинт, с которого игра начнёт при повторном входе.
 */
async function stageOf({ milestones, activityHash, activityName, defs }) {
  const baseName = baseActivityName(activityName);
  for (const milestone of Object.values(milestones ?? {})) {
    for (const entry of milestone?.activities ?? []) {
      const phases = entry?.phases ?? [];
      if (!phases.length) continue;

      let match = Number(entry.activityHash) === Number(activityHash);
      if (!match && baseName) {
        // Сложность (Мастер/Эксперт/Стандартный) — отдельный хеш той же активности.
        const variant = await defs.activity(entry.activityHash);
        match = Boolean(variant?.name) && baseActivityName(variant.name) === baseName;
      }
      if (!match) continue;

      const completed = phases.filter((phase) => phase.complete).length;
      // Все фазы закрыты — это либо уже пройденный рейд, либо повторный заход:
      // номер этапа тут неизвестен, лучше не показывать его вовсе.
      if (completed >= phases.length) return null;
      return { index: completed + 1, total: phases.length };
    }
  }
  return null;
}

function baseActivityName(name = "") {
  return String(name).split(":")[0].trim().toLowerCase();
}

/**
 * Выбираем персонажа, за которого сейчас играют (или играли последним).
 *
 * Нельзя опираться на «у кого есть активность»: Bungie не обнуляет
 * currentActivityHash у персонажа, из которого игрок вышел, и там навсегда
 * остаётся локация, где он ливнул. Из-за этого в орбите/при смене активности
 * показывался чужой персонаж на чужой локации. Признак текущего персонажа —
 * самый свежий вход: dateLastPlayed обновляется, пока за персонажа играют.
 */
function pickCharacter(characters, activities) {
  const entries = Object.entries(characters).map(([id, character]) => {
    const activity = activities[id] ?? {};
    return {
      id,
      lastPlayed: parseDate(character.dateLastPlayed),
      activity,
      activityStarted: parseDate(activity.dateActivityStarted),
    };
  });
  if (!entries.length) return null;

  // При равной дате входа (переключение в пределах секунды) выигрывает тот,
  // кто уже в активности, а не на орбите.
  entries.sort((a, b) => b.lastPlayed - a.lastPlayed || b.activityStarted - a.activityStarted);
  return entries[0];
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
