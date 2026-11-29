/**
 * Обёртка над @xhayper/discord-rpc: подключение, переподключение, обновление.
 */
import { Client } from "@xhayper/discord-rpc";
import { sleep } from "./util.js";

export class Rpc {
  constructor({ clientId, log = () => {} }) {
    this.clientId = clientId;
    this.log = log;
    this.client = null;
    this.ready = false;
    this.closing = false;
    this.lastPayload = null;
  }

  async connect() {
    // Уже подключены — не рвём рабочее соединение ради переподключения.
    if (this.ready && this.client) return;

    // Переподключение: закрываем старый клиент, чтобы не держать сокет.
    if (this.client) {
      this.closing = true;
      try {
        await this.client.destroy();
      } catch {
        /* уже отключён */
      }
      this.client = null;
    }
    this.closing = false;
    this.ready = false;

    const client = new Client({ clientId: this.clientId });
    this.client = client;

    client.on("ready", () => {
      this.ready = true;
      this.log("Discord: подключено");
    });
    client.on("disconnected", () => {
      this.ready = false;
      if (!this.closing) this.log("Discord: соединение потеряно");
    });
    client.on("error", (error) => {
      this.ready = false;
      if (!this.closing) this.log(`Discord: ${error?.message ?? error}`);
    });

    try {
      await Promise.race([
        client.login(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Таймаут подключения к Discord")), 20000),
        ),
      ]);
    } catch (error) {
      this.ready = false;
      throw describeLoginError(error);
    }

    // login() резолвится до события ready — ждём готовности с таймаутом.
    for (let i = 0; i < 50 && !this.ready; i += 1) await sleep(100);
    if (!this.ready) throw new Error("Discord не ответил на подключение. Он точно запущен?");
  }

  get user() {
    return this.client?.user ?? null;
  }

  async setActivity(payload) {
    if (!this.ready || !payload) return false;
    const user = this.user;
    if (!user) return false;
    try {
      const activity = { type: 0, ...payload };
      if (typeof user.setActivity === "function") await user.setActivity(activity);
      else await this.client.setActivity?.(activity);
      this.lastPayload = payload;
      return true;
    } catch (error) {
      this.log(`Discord: не удалось обновить присутствие (${error?.message ?? error})`);
      return false;
    }
  }

  async clear() {
    try {
      const user = this.user;
      if (user && typeof user.clearActivity === "function") await user.clearActivity();
      else await this.client?.clearActivity?.();
    } catch {
      /* при выходе это неважно */
    }
  }

  async destroy() {
    this.closing = true;
    this.ready = false;
    try {
      await this.client?.destroy();
    } catch {
      /* ignore */
    }
    this.client = null;
  }
}

function describeLoginError(error) {
  const message = String(error?.message ?? error);
  if (/ENOENT|ECONNREFUSED|pipe|connect/i.test(message)) {
    return new Error(
      "Не удалось подключиться к Discord. Проверьте, что клиент Discord запущен и вы вошли в аккаунт.",
    );
  }
  if (/invalid client id|invalid_client/i.test(message)) {
    return new Error("Discord отклонил Application ID — проверьте discordClientId в config.json.");
  }
  return new Error(`Ошибка подключения к Discord: ${message}`);
}
