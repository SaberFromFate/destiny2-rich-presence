/**
 * Русские названия подклассов Destiny 2.
 * Сгенерировано scripts/extract-subclasses.mjs из манифеста Bungie.
 * Ключ — itemHash подкласса, поэтому перевод не зависит от языка интерфейса игры.
 */
export const SUBCLASSES = {
  242419885: { ru: "Берсерк", en: "Berserker", element: "strand" },
  1751782730: { ru: "Буревестник", en: "Stormcaller", element: "arc" },
  3168997075: { ru: "Буревестник", en: "Stormcaller", element: "arc" },
  2932390016: { ru: "Воитель", en: "Striker", element: "arc" },
  2958378809: { ru: "Воитель", en: "Striker", element: "arc" },
  1334959255: { ru: "Громобежец", en: "Arcstrider", element: "arc" },
  2328211300: { ru: "Громобежец", en: "Arcstrider", element: "arc" },
  3291545503: { ru: "Заклинатель теней", en: "Shadebinder", element: "stasis" },
  3481861797: { ru: "Клинок зари", en: "Dawnblade", element: "solar" },
  3941205951: { ru: "Клинок зари", en: "Dawnblade", element: "solar" },
  3785442599: { ru: "Нитеходец", en: "Threadrunner", element: "strand" },
  2453351420: { ru: "Ночной охотник", en: "Nightstalker", element: "void" },
  3225959819: { ru: "Ночной охотник", en: "Nightstalker", element: "void" },
  2842471112: { ru: "Покровитель", en: "Sentinel", element: "void" },
  3382391785: { ru: "Покровитель", en: "Sentinel", element: "void" },
  3893112950: { ru: "Призматический варлок", en: "Prismatic Warlock", element: "prismatic" },
  4282591831: { ru: "Призматический охотник", en: "Prismatic Hunter", element: "prismatic" },
  1616346845: { ru: "Призматический титан", en: "Prismatic Titan", element: "prismatic" },
  873720784: { ru: "Ревенант", en: "Revenant", element: "stasis" },
  2550323932: { ru: "Солнцелом", en: "Sunbreaker", element: "solar" },
  3105935002: { ru: "Солнцелом", en: "Sunbreaker", element: "solar" },
  2849050827: { ru: "Странник пустоты", en: "Voidwalker", element: "void" },
  3887892656: { ru: "Странник пустоты", en: "Voidwalker", element: "void" },
  2240888816: { ru: "Стрелок", en: "Gunslinger", element: "solar" },
  3635991036: { ru: "Стрелок", en: "Gunslinger", element: "solar" },
  4204413574: { ru: "Темный ткач", en: "Broodweaver", element: "strand" },
  613647804: { ru: "Чудище", en: "Behemoth", element: "stasis" },
};

export function subclassName(hash, fallback) {
  return SUBCLASSES[hash]?.ru || fallback || SUBCLASSES[hash]?.en || "";
}
