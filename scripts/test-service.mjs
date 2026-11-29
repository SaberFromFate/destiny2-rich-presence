/**
 * Проверка жизненного цикла PresenceService: старт, стоп, повторный старт,
 * неверный ключ, отсутствие Discord-соединения.
 *
 *   node scripts/test-service.mjs
 */
import fs from "node:fs";
import { CONFIG_PATH } from "../src/config.js";
import { PresenceService } from "../src/service.js";

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, ""));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

function check(name, condition, detail = "") {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? "OK  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const service = new PresenceService(config, { connectRpc: false });
const states = [];
service.on("state", (s) => states.push({ phase: s.phase, running: s.running, status: s.snapshot?.status, error: s.error }));

console.log("— старт —");
await service.start();
await wait(1200);
let state = service.getState();
check("running после старта", state.running === true, `phase=${state.phase}`);
check("снимок получен", Boolean(state.snapshot), state.snapshot?.status);
check("страж определён", Boolean(state.membership?.displayName), state.membership?.displayName);
check("присутствие собрано", Boolean(state.presence?.details), state.presence?.details);
check("таймер только в активности", state.snapshot?.status !== "activity" ? !state.presence?.startTimestamp : true);

console.log("— стоп —");
await service.stop();
await wait(300);
state = service.getState();
check("running=false после стопа", state.running === false, `phase=${state.phase}`);
check("nextUpdateAt сброшен", state.nextUpdateAt === 0);

console.log("— повторный старт —");
await service.start();
await wait(1200);
state = service.getState();
check("старт после стопа", state.running === true && Boolean(state.snapshot));
const timersBefore = process._getActiveHandles().filter((h) => h.constructor?.name === "Timeout").length;
await service.stop();
await wait(300);

console.log("— неверный ключ —");
const bad = new PresenceService(
  { ...config, bungieApiKey: "0".repeat(32), oauth: { ...config.oauth } },
  { connectRpc: false },
);
let threw = false;
try {
  await bad.start();
} catch (error) {
  threw = true;
  console.log("     ошибка:", error.message.split("\n")[0]);
}
const badState = bad.getState();
check("неудачный старт пробрасывает ошибку", threw);
check("после неудачи running=false", badState.running === false, `phase=${badState.phase}`);
await bad.stop();

console.log("— без стража —");
const tokenFile = new URL("../data/auth.json", import.meta.url);
const backup = new URL("../data/auth.json.bak", import.meta.url);
let hadTokens = false;
try {
  fs.renameSync(tokenFile, backup);
  hadTokens = true;
} catch {
  /* токена и не было */
}
const anon = new PresenceService(
  { ...config, bungieApiKey: config.bungieApiKey, oauth: { clientId: "", clientSecret: "", redirectUrl: "" } },
  { connectRpc: false },
);
try {
  await anon.start();
  check("без стража старт запрещён", false);
} catch (error) {
  check("без стража понятная ошибка", /Не указан страж/.test(error.message), error.message.split("\n")[0]);
  check("состояние не зависло в running", anon.getState().running === false);
}
await anon.stop();
if (hadTokens) fs.renameSync(backup, tokenFile);

const failed = results.filter((r) => !r.ok);
console.log(`\nИтого: ${results.length - failed.length}/${results.length} проверок пройдено`);
process.exit(failed.length ? 1 : 0);
