/**
 * OAuth 2.0 Bungie: вход через системный браузер, локальный HTTPS-callback,
 * хранение и автоматическое обновление токенов.
 *
 * Bungie требует HTTPS даже для localhost, поэтому поднимаем локальный сервер
 * с самоподписанным сертификатом (браузер один раз покажет предупреждение).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import selfsigned from "selfsigned";
import { DATA_DIR, ensureDataDir } from "./config.js";

const AUTHORIZE_URL = "https://www.bungie.net/en/oauth/authorize";
const TOKEN_URL = "https://www.bungie.net/platform/app/oauth/token/";
const TOKEN_FILE = path.join(DATA_DIR, "auth.json");
const CERT_FILE = path.join(DATA_DIR, "oauth-cert.json");
const LOGIN_TIMEOUT_MS = 5 * 60_000;

export class AuthError extends Error {
  constructor(message, hint = "") {
    super(hint ? `${message}\n${hint}` : message);
    this.name = "AuthError";
    this.hint = hint;
  }
}

export class BungieAuth {
  /**
   * @param {{ clientId: string, clientSecret: string, redirectUrl: string, codec?: { encode: (s:string)=>string, decode: (s:string)=>string } }} options
   */
  constructor({ clientId, clientSecret, redirectUrl, codec } = {}) {
    this.clientId = clientId ?? "";
    this.clientSecret = clientSecret ?? "";
    this.redirectUrl = redirectUrl ?? "https://127.0.0.1:7778/callback";
    this.codec = codec ?? {
      encode: (text) => `plain:${text}`,
      decode: (text) => (text.startsWith("plain:") ? text.slice(6) : text),
    };
    this.tokens = null;
    this.membershipId = "";
    this.refreshing = null;
  }

  get configured() {
    return Boolean(this.clientId && this.clientSecret && this.redirectUrl);
  }

  get isLinked() {
    return Boolean(this.tokens?.refresh_token || this.tokens?.access_token);
  }

  get expiresAt() {
    if (!this.tokens) return 0;
    return (this.tokens.obtainedAt ?? 0) + (this.tokens.expires_in ?? 0) * 1000;
  }

  load() {
    try {
      const raw = fs.readFileSync(TOKEN_FILE, "utf8");
      const decoded = this.codec.decode(raw);
      const data = JSON.parse(decoded);
      this.tokens = data.tokens ?? null;
      this.membershipId = data.membershipId ?? "";
    } catch {
      this.tokens = null;
      this.membershipId = "";
    }
    return this;
  }

  save() {
    ensureDataDir();
    const payload = JSON.stringify({ tokens: this.tokens, membershipId: this.membershipId });
    fs.writeFileSync(TOKEN_FILE, this.codec.encode(payload), "utf8");
  }

  async logout() {
    this.tokens = null;
    this.membershipId = "";
    try {
      fs.unlinkSync(TOKEN_FILE);
    } catch {
      /* уже нет */
    }
  }

  /** Действующий access token или null. Обновляет его заранее, за 2 минуты до конца. */
  async getAccessToken({ force = false } = {}) {
    if (!this.tokens?.access_token) return null;
    if (!force && this.expiresAt - Date.now() > 120_000) return this.tokens.access_token;

    if (!this.tokens.refresh_token) {
      return force || this.expiresAt < Date.now() ? null : this.tokens.access_token;
    }

    if (!this.refreshing) {
      this.refreshing = this.#refresh().finally(() => {
        this.refreshing = null;
      });
    }
    try {
      await this.refreshing;
      return this.tokens?.access_token ?? null;
    } catch {
      return null;
    }
  }

  async #refresh() {
    if (!this.configured) throw new AuthError("OAuth не настроен: нужны client_id и client_secret.");
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: this.tokens.refresh_token,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(20000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      throw new AuthError(
        "Не удалось обновить токен Bungie.",
        data.error_description || data.error || "Войдите заново.",
      );
    }
    this.tokens = { ...data, obtainedAt: Date.now() };
    this.save();
  }

  /**
   * Полный интерактивный вход.
   * @param {{ openBrowser: (url: string) => void, onStatus?: (text: string) => void }} options
   */
  async loginInteractive({ openBrowser, onStatus = () => {} }) {
    if (!this.configured) {
      throw new AuthError(
        "OAuth не настроен.",
        "Укажите OAuth client_id, client_secret и Redirect URL из приложения на bungie.net.",
      );
    }

    const redirect = parseRedirect(this.redirectUrl);
    const state = crypto.randomBytes(16).toString("hex");
    const cert = await loadCertificate();
    const flow = this.#waitForCode(redirect, state, onStatus, cert);
    const authorizeUrl = `${AUTHORIZE_URL}?client_id=${encodeURIComponent(
      this.clientId,
    )}&response_type=code&state=${state}`;

    onStatus("Готовлю локальный сервер…");
    await flow.ready;

    onStatus("Открываю браузер для входа в Bungie…");
    openBrowser(authorizeUrl);

    const code = await flow.code;
    onStatus("Получил код, обмениваю на токен…");
    await this.#exchangeCode(code, redirect.href);
    onStatus("Токен получен.");
    return this.tokens;
  }

  /** Резервный путь: пользователь вставляет код из адресной строки вручную. */
  async loginWithCode(rawCode) {
    const code = String(rawCode).trim();
    if (!code) throw new AuthError("Пустой код авторизации.");
    await this.#exchangeCode(code, this.redirectUrl);
    return this.tokens;
  }

  async #exchangeCode(code, redirectUri) {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: redirectUri,
    });
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(20000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      throw new AuthError(
        "Bungie отклонил код авторизации.",
        data.error_description || data.error || "Код живёт несколько минут — попробуйте войти заново.",
      );
    }
    this.tokens = { ...data, obtainedAt: Date.now() };
    this.membershipId = data.membership_id ?? "";
    this.save();
  }

  /** Поднимаем HTTPS-сервер на порту из Redirect URL и ждём код. */
  #waitForCode(redirect, state, onStatus, cert) {
    let markReady;
    let markFail;
    const ready = new Promise((resolve, reject) => {
      markReady = resolve;
      markFail = reject;
    });
    ready.catch(() => {});

    const code = new Promise((resolve, reject) => {
      let server = null;
      let settled = false;

      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        setTimeout(() => server?.close(), 500).unref?.();
        if (error) {
          markFail(error);
          reject(error);
        } else {
          resolve(value);
        }
      };

      const timer = setTimeout(() => {
        finish(
          new AuthError(
            "Время ожидания входа истекло.",
            "Проверьте, что Redirect URL в приложении Bungie совпадает с указанным здесь.",
          ),
        );
      }, LOGIN_TIMEOUT_MS);

      const handler = (req, res) => {
        const url = new URL(req.url, `${redirect.protocol}//${redirect.host}`);
        if (url.pathname !== redirect.pathname) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Не тот путь callback.");
          return;
        }
        const error = url.searchParams.get("error");
        const received = url.searchParams.get("code");
        const returnedState = url.searchParams.get("state");

        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(resultPage(Boolean(received) && !error && returnedState === state));

        if (error) {
          finish(new AuthError("Bungie вернул ошибку авторизации.", String(error)));
          return;
        }
        if (returnedState !== state) {
          finish(new AuthError("Не совпал state — вход отклонён ради безопасности."));
          return;
        }
        if (!received) {
          finish(new AuthError("Bungie не вернул код авторизации."));
          return;
        }
        finish(null, received);
      };

      try {
        server = https.createServer({ key: cert.key, cert: cert.cert }, handler);
      } catch (error) {
        finish(new AuthError("Не удалось создать сертификат для локального сервера.", error.message));
        return;
      }

      server.on("error", (error) => {
        if (error.code === "EADDRINUSE") {
          finish(
            new AuthError(
              `Порт ${redirect.port} занят.`,
              "Закройте программу, которая его использует, или укажите другой Redirect URL (и обновите его на bungie.net).",
            ),
          );
        } else {
          finish(new AuthError(`Локальный сервер не запустился: ${error.message}`));
        }
      });

      server.listen(Number(redirect.port), redirect.hostname, () => {
        markReady();
        onStatus(`Жду подтверждения в браузере (${redirect.origin}${redirect.pathname})…`);
      });
    });

    code.catch(() => {});
    return { ready, code };
  }
}

function parseRedirect(redirectUrl) {
  let url;
  try {
    url = new URL(redirectUrl);
  } catch {
    throw new AuthError(
      "Redirect URL некорректен.",
      "Формат: https://127.0.0.1:7778/callback — ровно как в приложении на bungie.net.",
    );
  }
  if (url.protocol !== "https:") {
    throw new AuthError(
      "Bungie принимает только HTTPS-redirect.",
      "Укажите, например, https://127.0.0.1:7778/callback",
    );
  }
  return url;
}

/** Самоподписанный сертификат для 127.0.0.1 / localhost, создаётся один раз. */
async function loadCertificate() {
  ensureDataDir();
  try {
    const cached = JSON.parse(fs.readFileSync(CERT_FILE, "utf8"));
    if (cached.key && cached.cert) return cached;
  } catch {
    /* создадим новый */
  }
  const pems = await selfsigned.generate(
    [{ name: "commonName", value: "127.0.0.1" }],
    {
      keySize: 2048,
      days: 3650,
      algorithm: "sha256",
      extensions: [
        { name: "basicConstraints", cA: false },
        {
          name: "subjectAltName",
          altNames: [
            { type: 2, value: "localhost" },
            { type: 7, ip: "127.0.0.1" },
          ],
        },
      ],
    },
  );
  const privateKey = pems.private ?? pems.key;
  if (!privateKey || !pems.cert) {
    throw new AuthError("selfsigned не вернул сертификат.");
  }
  const cert = { key: privateKey, cert: pems.cert };
  fs.writeFileSync(CERT_FILE, JSON.stringify(cert), "utf8");
  return cert;
}

function resultPage(ok) {
  const title = ok ? "Готово" : "Не получилось";
  const text = ok
    ? "Вход выполнен. Можно закрыть эту вкладку и вернуться в приложение."
    : "Не удалось завершить вход. Вернитесь в приложение и попробуйте снова.";
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><title>${title}</title>
<style>
  html,body{height:100%;margin:0;background:#0b0d12;color:#e8eaf0;
    font:16px/1.5 "Segoe UI",system-ui,sans-serif;display:grid;place-items:center}
  .box{text-align:center;max-width:420px;padding:32px}
  h1{font-weight:600;letter-spacing:.14em;text-transform:uppercase;font-size:15px;color:#d7b377;margin:0 0 14px}
  p{margin:0;color:#9aa2b4}
</style>
<div class="box"><h1>${title}</h1><p>${text}</p></div></html>`;
}
