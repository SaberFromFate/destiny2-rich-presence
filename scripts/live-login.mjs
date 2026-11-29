/**
 * Живая проверка OAuth и данных профиля реальными ключами.
 * Открывает браузер, ждёт callback, затем проверяет refresh и сборку присутствия.
 *
 *   node scripts/live-login.mjs
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import { CONFIG_PATH } from "../src/config.js";
import { BungieAuth } from "../src/auth.js";
import { BungieClient } from "../src/bungie.js";
import { Definitions } from "../src/defs.js";
import { getSnapshot } from "../src/destiny.js";
import { buildPresence } from "../src/presence.js";

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, ""));
const auth = new BungieAuth(config.oauth).load();

const step = (text) => console.log(`\n[${new Date().toLocaleTimeString("ru-RU")}] ${text}`);
const mask = (value) => (value ? `${String(value).slice(0, 6)}… (${String(value).length} симв.)` : "нет");

if (auth.isLinked) {
  step("Токен уже есть в data/auth.json — начинаю с проверки refresh");
} else {
  step("Открываю браузер для входа");
  await auth.loginInteractive({
    openBrowser: (url) => {
      console.log("URL авторизации:", url);
      execFile("rundll32.exe", ["url.dll,FileProtocolHandler", url]);
    },
    onStatus: (text) => console.log(" ·", text),
  });
}

step("Токены получены");
console.log("access:", mask(auth.tokens?.access_token));
console.log("refresh:", mask(auth.tokens?.refresh_token));
console.log("membership_id:", auth.tokens?.membership_id, "| expires_in:", auth.tokens?.expires_in);

step("Проверяю автообновление (force refresh)");
try {
  const fresh = await auth.getAccessToken({ force: true });
  console.log("refresh работает, новый access:", mask(fresh));
} catch (error) {
  console.log("REFRESH FAIL:", error.message, error.hint ?? "");
}

const bungie = new BungieClient({ apiKey: config.bungieApiKey, language: config.language, auth });
const defs = new Definitions(bungie, { log: (m) => console.log(" ·", m) });

step("GetMembershipsForCurrentUser");
try {
  const memberships = await bungie.getMembershipsForCurrentUser();
  const list = memberships.destinyMemberships ?? [];
  console.log("аккаунтов:", list.length);
  for (const m of list) {
    console.log(`  ${m.membershipType} ${m.displayName} crossSave=${m.crossSaveOverride} public=${m.isPublic}`);
  }
} catch (error) {
  console.log("MEMBERSHIPS FAIL:", error.message, error.hint ?? "");
}

step("Манифест и определения");
await defs.init();

step("GetProfile + сборка снимка");
try {
  const memberships = await bungie.getMembershipsForCurrentUser();
  const card =
    (memberships.destinyMemberships ?? []).find(
      (m) => m.crossSaveOverride && m.crossSaveOverride === m.membershipType,
    ) ?? memberships.destinyMemberships?.[0];
  const membership = {
    membershipType: card.crossSaveOverride || card.membershipType,
    membershipId: card.membershipId,
    displayName: card.displayName,
  };
  console.log("страж:", membership.displayName, `(${membership.membershipType}/${membership.membershipId})`);
  const snapshot = await getSnapshot({ bungie, defs, membership });
  console.log("статус:", snapshot.status);
  console.log("класс:", snapshot.guardian?.className, "| свет:", snapshot.guardian?.light);
  console.log("подкласс:", snapshot.subclass?.name, "| стихия:", snapshot.subclass?.element?.key);
  console.log("эмблема:", snapshot.guardian?.emblem?.name || "(без названия)");
  console.log("активность:", snapshot.activity?.name || "—", "|", snapshot.activity?.typeName || "—");
  console.log("арт:", snapshot.activity?.image || snapshot.guardian?.emblemBackground);
  const presence = buildPresence(snapshot, config, { sessionStart: Date.now() });
  console.log("payload:", JSON.stringify(presence, null, 2));
} catch (error) {
  console.log("PROFILE FAIL:", error.message, error.hint ?? "");
}

step("Готово");
process.exit(0);
