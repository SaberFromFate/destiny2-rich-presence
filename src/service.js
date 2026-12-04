/**
 * Ядро присутствия, не зависящее от интерфейса.
 * Используется и консолью (src/index.js), и окном Electron (app/main.js).
 */
import { EventEmitter } from "node:events";
import { BungieAuth } from "./auth.js";
import { BungieClient, BungieError } from "./bungie.js";
import { Definitions } from "./defs.js";
import { getSnapshot } from "./destiny.js";
import { ORBIT_ART, buildPresence } from "./presence.js";
import { DiscordAssets } from "./discord-assets.js";
import { Rpc } from "./rpc.js";
import { SteamLink } from "./steam.js";
import { isDestinyRunning, getDestinyStartTime } from "./game.js";
import { createActivityState, stabilizeActivity } from "./activity-cache.js";

export class PresenceService extends EventEmitter {
  /**
   * @param {object} config
   * @param {{ codec?: { encode: Function, decode: Function } }} options
   */
  constructor(config, { codec, connectRpc = true } = {}) {
    super();
    this.config = config;
    this.connectRpc = connectRpc;
    this.auth = new BungieAuth({ ...config.oauth, codec }).load();
    this.bungie = new BungieClient({
      apiKey: config.bungieApiKey,
      language: config.language,
      auth: this.auth,
    });
    this.defs = new Definitions(this.bungie, { log: (message) => this.log(message) });
    this.discordAssets = new DiscordAssets(config.discordClientId);
    this.rpc = new Rpc({ clientId: config.discordClientId, log: (m) => this.log(m) });
    this.steam = new SteamLink({ log: (message) => this.log(message) });
    this.sessionStart = Date.now();
    this.timer = null;
    this.stopping = false;
    this.gameWasRunning = null;
    this.forceCharacterSelect = false;
    this.forceCharacterSelectSince = 0;
    /** Начало текущей сессии игры: таймер в профиле идёт от запуска Destiny 2. */
    this.gameSessionStart = 0;
    /** true, если gameSessionStart взят из реального времени старта процесса. */
    this.gameSessionStartExact = false;
    /**
     * Кэш активностей для защиты от откатов Bungie API:
     * current — показываемая, history — те, с которых уже ушли.
     */
    this.activityCache = createActivityState();
    this.state = {
      phase: "idle",
      running: false,
      rpcReady: false,
      membership: null,
      snapshot: null,
      presence: null,
      error: null,
      apiCalls: 0,
      nextUpdateAt: 0,
      lastUpdateAt: 0,
      sessionStart: this.sessionStart,
      previewImage: null,
      auth: this.authSummary(),
    };
  }

  log(message) {
    this.emit("log", String(message));
  }

  authSummary() {
    return {
      configured: this.auth.configured,
      linked: this.auth.isLinked,
      expiresAt: this.auth.expiresAt,
    };
  }

  getState() {
    return this.state;
  }

  #push(patch = {}) {
    Object.assign(this.state, patch);
    if (this.state.snapshot && this.state.snapshot.status !== "offline") {
      const { activity } = this.state.snapshot;
      this.state.previewImage = activity?.image || ORBIT_ART;
    } else {
      this.state.previewImage = null;
    }
    this.state.auth = this.authSummary();
    this.state.rpcReady = Boolean(this.rpc.ready);
    this.emit("state", this.state);
  }

  async start() {
    if (this.state.running) return;
    this.stopping = false;
    this.#push({ phase: "starting", running: true, error: null });
    this.log("Запуск присутствия…");

    try {
      try {
        await this.defs.init();
        this.log(`Манифест ${this.defs.data.version ?? "—"} · язык ${this.config.language}`);
      } catch (error) {
        this.log(`Манифест не загрузился: ${error.message}`);
      }

      await this.#resolveMembership();

      try {
        await this.discordAssets.refresh();
        if (this.discordAssets.known) {
          this.log(`Арт для Discord: загружено ${this.discordAssets.loaded} из ${this.discordAssets.total}`);
        } else {
          this.log(`Арт для Discord: пак ${this.discordAssets.total} картинок, ключи отправляются как есть.`);
        }
      } catch {
        /* список ассетов не критичен */
      }

      if (this.connectRpc) {
        try {
          await this.rpc.connect();
        } catch (error) {
          this.log(error.message);
        }
      }

      // Ссылка Steam нужна только для кнопки; её отсутствие не мешает статусу.
      this.steam.poll();

      this.#push({ phase: "running" });
      await this.tick();
    } catch (error) {
      // Неудачный старт не должен оставлять интерфейс в состоянии «работает».
      this.stopping = true;
      this.#push({ phase: "idle", running: false, error: error.message, nextUpdateAt: 0 });
      if (this.connectRpc) {
        await this.rpc.clear();
        await this.rpc.destroy();
      }
      throw error;
    }
  }

  async stop() {
    this.stopping = true;
    clearTimeout(this.timer);
    if (this.connectRpc) {
      await this.rpc.clear();
      await this.rpc.destroy();
    }
    this.defs.flush();
    this.steam.stop();
    this.gameSessionStart = 0;
    this.gameSessionStartExact = false;
    this.activityCache = createActivityState();
    this.#push({
      phase: "idle",
      running: false,
      rpcReady: false,
      nextUpdateAt: 0,
      presence: null,
      snapshot: null,
      error: null,
    });
    this.log("Присутствие снято.");
  }

  async #resolveMembership() {
    const cached = this.state.membership;
    if (cached?.membershipId && cached?.membershipType) return cached;

    // Токен могли обновить извне (консоль, повторный вход) — перечитываем файл.
    if (!this.auth.isLinked) this.auth.load();

    let authError = null;
    if (this.auth.isLinked) {
      try {
        const memberships = await this.bungie.getMembershipsForCurrentUser();
        const card = pickDestinyMembership(memberships);
        if (card) {
          this.state.membership = {
            membershipType: card.crossSaveOverride || card.membershipType,
            membershipId: card.membershipId,
            displayName:
              card.bungieGlobalDisplayName ||
              card.displayName ||
              memberships?.bungieNetUser?.displayName ||
              "Страж",
            isPublic: true,
            viaAuth: true,
          };
          this.log(`Вход через Bungie: ${this.state.membership.displayName}`);
          return this.state.membership;
        }
      } catch (error) {
        authError = error;
        this.log(`Не удалось получить профиль по токену: ${error.message}`);
      }
    }

    if (this.config.bungieName) {
      this.state.membership = await this.bungie.resolveMembership(this.config.bungieName);
      this.log(`Страж: ${this.state.membership.displayName}`);
      return this.state.membership;
    }

    if (this.config.membershipType && this.config.membershipId) {
      this.state.membership = {
        membershipType: Number(this.config.membershipType),
        membershipId: String(this.config.membershipId),
        displayName: this.config.bungieName || "Страж",
        isPublic: true,
      };
      return this.state.membership;
    }

    // Токен есть, но профиль не отдался — показываем настоящую причину,
    // иначе «не указан страж» вводит в заблуждение при неверном ключе.
    if (authError) throw authError;

    throw new BungieError("Не указан страж.", {
      hint: "Войдите через Bungie или укажите имя вида Guardian#1234.",
    });
  }

  async tick() {
    if (this.stopping || !this.state.running) return;
    const tickStarted = Date.now();

    if (this.connectRpc && !this.rpc.ready && !this.rpc.closing) {
      try {
        await this.rpc.connect();
      } catch {
        /* Discord ещё не запущен — попробуем позже */
      }
    }

    try {
      if (!this.state.membership) await this.#resolveMembership();
      const steam = this.steam.poll();
      let snapshot = await getSnapshot({
        bungie: this.bungie,
        defs: this.defs,
        membership: this.state.membership,
      });

      const previousGameState = this.gameWasRunning;
      let gameRunning = isDestinyRunning();
      if (previousGameState === true && !gameRunning) {
        // tasklist изредка «теряет» процесс на один запрос. Прежде чем снимать
        // присутствие и обнулять таймер, перепроверяем без кэша.
        await new Promise((resolve) => setTimeout(resolve, 800));
        gameRunning = isDestinyRunning({ fresh: true });
      }

      if (previousGameState === null) {
        // Приложение только что стартовало: не считаем текущий запуск игры
        // «только что запущенным».
        this.gameWasRunning = gameRunning;
      } else if (!previousGameState && gameRunning) {
        // Игру запустили при работающем приложении. Но если это не новый
        // запуск, а ложный пропуск процесса (тот же самый destiny2.exe),
        // сессию не начинаем заново — иначе таймер сбрасывается посреди игры.
        const start = getDestinyStartTime();
        const sameSession =
          start > 0 &&
          this.gameSessionStart > 0 &&
          Math.abs(start - this.gameSessionStart) < 5000;
        if (!sameSession) {
          // До выхода в мир показываем «Выбирает персонажа», не дожидаясь Steam.
          this.forceCharacterSelect = true;
          this.forceCharacterSelectSince = Date.now();
          this.gameSessionStart = start;
          this.gameSessionStartExact = start > 0;
          this.activityCache = createActivityState();
        }
        this.gameWasRunning = true;
      } else {
        this.gameWasRunning = gameRunning;
      }

      if (!gameRunning) {
        // Bungie может ещё минуту отдавать орбиту после выхода из игры.
        // Локальный процесс — более быстрый и надёжный признак.
        this.forceCharacterSelect = false;
        this.gameSessionStart = 0;
        this.gameSessionStartExact = false;
        this.activityCache = createActivityState();
        if (snapshot.status !== "offline") {
          snapshot.status = "offline";
          snapshot.activity = null;
          snapshot.stage = null;
        }
      } else {
        // Время запуска процесса нужно один раз за сессию — таймер в профиле
        // считается от захода в игру, а не от смены активности.
        if (!this.gameSessionStart) {
          const start = getDestinyStartTime();
          this.gameSessionStart = start || Date.now();
          this.gameSessionStartExact = start > 0;
        } else if (!this.gameSessionStartExact) {
          // В прошлый раз PowerShell не отдал время старта — пробуем ещё,
          // чтобы таймер не остался от запасного Date.now().
          const start = getDestinyStartTime();
          if (start > 0) {
            this.gameSessionStart = start;
            this.gameSessionStartExact = true;
          }
        }

        if (steam.inWorld) this.forceCharacterSelect = false;
        // Если Steam недоступен (не Steam-версия), не держим заглушку вечно.
        if (
          this.forceCharacterSelect &&
          !steam.ready &&
          Date.now() - this.forceCharacterSelectSince > 30_000
        ) {
          this.forceCharacterSelect = false;
        }

        const characterSelect =
          this.forceCharacterSelect ||
          (steam.ready &&
            !steam.inWorld &&
            // Пустой статус сразу после возврата из мира — игрока выкинуло
            // на выбор персонажа. При старте приложения верим ему с задержкой,
            // потому что первый ответ Steam приходит из кэша.
            (steam.seenInWorld || steam.blankConfirmed));

        if (characterSelect) {
          // Steam видит запущенную игру, но статус пуст: страж на выборе
          // персонажа (или логине/загрузке). Bungie в этот момент может
          // отдавать активность прошлой сессии — ей верить нельзя.
          snapshot.status = "characterSelect";
          snapshot.activity = null;
          snapshot.stage = null;
          snapshot.fireteam = 0;
          snapshot.maxFireteam = 0;
          // Историю активностей не сбрасываем: Steam на загрузке может на
          // один тик показать пустой статус, а Bungie в этот момент отдаёт
          // прошлую активность — после загрузки она не должна мелькнуть.
        } else if (steam.inWorld && snapshot.status === "offline") {
          // Steam уже пустил стража в мир, а Bungie ещё отдаёт 0 — показываем
          // орбиту, пока профиль не обновится.
          snapshot.status = "orbit";
          snapshot.maxFireteam = 6;
        }

        snapshot = this.#stabilizeActivity(snapshot);
      }

      // Ключи ассетов могли появиться после загрузки в портал — обновляем раз в 10 минут.
      await this.discordAssets.refresh();
      const artKey = this.discordAssets.resolve({
        hash: snapshot.activity?.hash,
        typeHash: snapshot.activity?.typeHash,
        destinationHash: snapshot.activity?.destinationHash,
        status: snapshot.status,
      });

      const joinUrl = this.config.joinButton !== false ? this.steam.joinUrl() : null;
      const presence = buildPresence(snapshot, this.config, {
        sessionStart: this.gameSessionStart || this.sessionStart,
        artKey,
        joinUrl,
      });

      const wasShowing = Boolean(this.state.presence);
      if (this.connectRpc) {
        if (presence) await this.rpc.setActivity(presence);
        else await this.rpc.clear();
      }
      if (!presence && wasShowing) this.log("Destiny 2 закрыта — присутствие снято.");

      this.#push({
        snapshot,
        presence,
        error: null,
        apiCalls: this.bungie.calls,
        lastUpdateAt: Date.now(),
        phase: "running",
      });
    } catch (error) {
      const message = error instanceof BungieError ? error.message : String(error?.message ?? error);
      this.log(message);
      this.#push({ error: message, apiCalls: this.bungie.calls });
    }

    if (this.stopping || !this.state.running) return;

    // Держим фиксированный период: время запроса вычитается из паузы,
    // иначе реальный шаг становится «интервал + длительность запроса».
    const interval = this.state.error
      ? Math.max(15, this.config.updateIntervalSec)
      : this.config.updateIntervalSec;
    const delay = Math.max(1000, interval * 1000 - (Date.now() - tickStarted));
    this.#push({ nextUpdateAt: Date.now() + delay });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick().catch(() => {}), delay);
  }

  /** Делегирует в activity-cache.js: там вся логика защиты от откатов. */
  #stabilizeActivity(snapshot) {
    return stabilizeActivity(this.activityCache, snapshot, { log: (message) => this.log(message) });
  }

  /** Вход через Bungie: поднимает локальный HTTPS-callback и открывает браузер. */
  async login({ openBrowser }) {
    const tokens = await this.auth.loginInteractive({
      openBrowser,
      onStatus: (text) => this.log(text),
    });
    await this.#afterLogin();
    return tokens;
  }

  async loginWithCode(code) {
    await this.auth.loginWithCode(code);
    await this.#afterLogin();
  }

  /** После входа сразу подхватываем профиль и запускаем присутствие. */
  async #afterLogin() {
    this.log("Токен сохранён, обновляю профиль…");
    this.state.membership = null;
    this.#push({});
    await this.defs.init();
    await this.#resolveMembership();
    if (!this.state.running) await this.start();
    else await this.tick();
  }

  async logout() {
    // Без токена и без имени опрашивать некого — снимаем присутствие.
    if (this.state.running) await this.stop();
    await this.auth.logout();
    this.state.membership = null;
    this.#push({});
    this.log("Токен Bungie удалён.");
  }

  /** Проверка соединения с Discord без запуска цикла. */
  async testDiscord() {
    try {
      await this.rpc.connect();
      return { ok: true };
    } catch (error) {
      // Discord иногда не успевает поднять IPC сразу после старта — одна повторная попытка.
      try {
        await new Promise((r) => setTimeout(r, 800));
        await this.rpc.connect();
        return { ok: true };
      } catch {
        return { ok: false, error: error.message };
      }
    }
  }
}

function pickDestinyMembership(memberships) {
  const list = Array.isArray(memberships?.destinyMemberships) ? memberships.destinyMemberships : [];
  if (!list.length) return null;
  // Основной аккаунт cross-save — тот, у которого тип совпадает с crossSaveOverride.
  return (
    list.find((m) => m.crossSaveOverride && m.crossSaveOverride === m.membershipType) ??
    list.find((m) => m.crossSaveOverride) ??
    list[0]
  );
}
