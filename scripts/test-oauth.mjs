/**
 * Проверка OAuth-обвязки без реальных ключей Bungie:
 * поднимается HTTPS-сервер, «браузер» сам дергает callback,
 * обмен кода падает на стороне Bungie — но весь путь проверяется.
 *
 *   node scripts/test-oauth.mjs
 */
import https from "node:https";
import { BungieAuth } from "../src/auth.js";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const auth = new BungieAuth({
  clientId: "00000000000000000000000000000000",
  clientSecret: "test-secret",
  redirectUrl: "https://127.0.0.1:7799/callback",
});

const timeout = setTimeout(() => {
  console.error("FAIL: таймаут");
  process.exit(1);
}, 20000);

function fakeBrowser(url) {
  const parsed = new URL(url);
  const state = parsed.searchParams.get("state");
  console.log("1. authorize URL получен, response_type =", parsed.searchParams.get("response_type"));

  return new Promise((resolve, reject) => {
    const request = https.get(
      {
        hostname: "127.0.0.1",
        port: 7799,
        path: `/callback?code=fake-code&state=${state}`,
        rejectUnauthorized: false,
      },
      (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => {
          console.log(
            "2. callback-сервер ответил:",
            response.statusCode,
            "· страница:",
            body.includes("Готово") ? "Готово" : "ошибка",
          );
          resolve(response.statusCode);
        });
      },
    );
    request.on("error", reject);
  });
}

try {
  await auth.loginInteractive({
    openBrowser: (url) => {
      fakeBrowser(url).catch((error) => console.error("browser-sim error:", error.message));
    },
  });
  console.log("UNEXPECTED: вход якобы прошёл");
  process.exit(1);
} catch (error) {
  clearTimeout(timeout);
  console.log("3. обмен кода завершился ошибкой:", error.message.split("\n")[0]);
  const expected = /отклонил код/i.test(error.message);
  console.log(expected ? "OK: цепочка работает (ошибка ожидаема с фейковыми ключами)" : "ПРОВЕРЬТЕ: неожиданная ошибка");
  if (error.hint) console.log("   подсказка:", error.hint);
  process.exit(expected ? 0 : 1);
}
