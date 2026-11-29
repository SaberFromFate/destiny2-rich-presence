/**
 * Минимальный клиент Bungie API: только то, что нужно для присутствия.
 * ErrorCode === 1 означает успех, всё остальное — ошибка платформы.
 */

const API_ROOT = "https://www.bungie.net/Platform";

export class BungieError extends Error {
  constructor(message, { code = -1, status = 0, hint = "" } = {}) {
    super(hint ? `${message}\n${hint}` : message);
    this.name = "BungieError";
    this.code = code;
    this.status = status;
    this.hint = hint;
  }
}

/** Ограничитель параллельных запросов, чтобы не ловить 429 от Bungie. */
class Limiter {
  constructor(max) {
    this.max = max;
    this.active = 0;
    this.waiters = [];
  }
  async run(task) {
    if (this.active >= this.max) {
      await new Promise((resolve) => this.waiters.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}

export class BungieClient {
  constructor({ apiKey, language = "ru", timeoutMs = 20000, auth = null }) {
    this.apiKey = apiKey;
    this.language = language;
    this.timeoutMs = timeoutMs;
    this.auth = auth;
    this.definitions = new Limiter(6);
    this.calls = 0;
  }

  async request(path, { method = "GET", body, language, retries = 1, authRetry = true } = {}) {
    const url = `${API_ROOT}${path}`;
    this.calls += 1;

    let token = null;
    try {
      token = this.auth ? await this.auth.getAccessToken() : null;
    } catch {
      token = null;
    }

    let response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          "X-API-Key": this.apiKey,
          "Accept-Language": language ?? this.language,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (retries > 0) {
        await new Promise((r) => setTimeout(r, 800));
        return this.request(path, { method, body, language, retries: retries - 1, authRetry });
      }
      throw new BungieError(`Нет связи с Bungie API: ${error.message}`);
    }

    const text = await response.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new BungieError(`Bungie API вернул не JSON (HTTP ${response.status}).`, {
        status: response.status,
      });
    }

    if (payload.ErrorCode === 1) return payload.Response;

    // Токен протух (или отозван): обновляем один раз и повторяем.
    if ((response.status === 401 || payload.ErrorCode === 99) && token && authRetry && this.auth) {
      try {
        await this.auth.getAccessToken({ force: true });
      } catch {
        /* ниже вернём исходную ошибку */
      }
      return this.request(path, { method, body, language, retries, authRetry: false });
    }

    // 429 — слишком много запросов; подождём и повторим один раз.
    if (response.status === 429 && retries > 0) {
      await new Promise((r) => setTimeout(r, 2500));
      return this.request(path, { method, body, language, retries: retries - 1, authRetry });
    }

    throw new BungieError(localize(payload.Message) || payload.ErrorStatus || "Ошибка Bungie API", {
      code: payload.ErrorCode,
      status: response.status,
      hint:
        response.status === 401
          ? "Проверьте, что API Key и OAuth-ключи из одного приложения Bungie и что вход выполнен."
          : hintFor(payload.ErrorCode),
    });
  }

  /** "Guardian#1234" -> карточка аккаунта. */
  async searchPlayer(displayName, displayNameCode) {
    const results = await this.request("/Destiny2/SearchDestinyPlayerByBungieName/all/", {
      method: "POST",
      body: { displayName, displayNameCode: displayNameCode ?? 0 },
    });
    return Array.isArray(results) ? results : [];
  }

  /**
   * Ищет аккаунт и нормализует данные для запросов профиля.
   * Возвращает { membershipType, membershipId, displayName, isPublic }.
   */
  async resolveMembership(bungieName) {
    const raw = String(bungieName).trim();
    const match = raw.match(/^(.*?)(?:#(\d+))?$/);
    const displayName = (match?.[1] ?? raw).trim();
    const code = match?.[2] ? Number(match[2]) : 0;

    const results = await this.searchPlayer(displayName, code);
    if (!results.length) {
      throw new BungieError(`Аккаунт «${raw}» не найден.`, {
        hint: "Имя чувствительно к регистру и требует код: Guardian#1234. Проверьте его в игре или на bungie.net.",
      });
    }

    // При cross-save используем основную платформу (crossSaveOverride).
    const card = results[0];
    return {
      membershipType: card.crossSaveOverride || card.membershipType,
      membershipId: card.membershipId,
      displayName: card.bungieGlobalDisplayName
        ? `${card.bungieGlobalDisplayName}#${String(card.bungieGlobalDisplayNameCode ?? 0).padStart(4, "0")}`
        : card.displayName,
      isPublic: card.isPublic !== false,
    };
  }

  /**
   * Профиль одним запросом: персонажи, активности, снаряжение,
   * прогресс рейдов (этап) и боевая группа (transitory).
   */
  getProfile(membershipType, membershipId) {
    const components = "200,202,204,205,305,1000";
    return this.request(
      `/Destiny2/${membershipType}/Profile/${membershipId}/?components=${components}`,
    );
  }

  getManifest() {
    return this.request("/Destiny2/Manifest/");
  }

  /** Текущий пользователь по OAuth-токену: список платформ и имя. */
  getMembershipsForCurrentUser() {
    return this.request("/User/GetMembershipsForCurrentUser/");
  }

  /** Одно определение из манифеста (лёгкий запрос вместо мегабайтных таблиц). */
  getDefinition(entityType, hash) {
    return this.definitions.run(() =>
      this.request(`/Destiny2/Manifest/${entityType}/${hash}/`),
    );
  }
}

function localize(message = "") {
  const text = String(message);
  if (/api key is invalid|invalid.*key/i.test(text)) return "Bungie API Key неверный.";
  if (/sign.?in to continue/i.test(text)) return "Bungie не принял ключ или токен.";
  if (/not found|no.*membership/i.test(text)) return "Аккаунт не найден.";
  if (/privacy|private/i.test(text)) return "Профиль закрыт настройками приватности.";
  if (/maintenance|unavailable|down/i.test(text)) return "Bungie API временно недоступен.";
  return text;
}

function hintFor(code) {
  switch (code) {
    case 5:
      return "Система Bungie на обслуживании — попробуйте позже.";
    case 7:
      return "Проверьте правильность API-ключа.";
    case 18:
      return "Профиль закрыт настройками приватности. Откройте bungie.net → Settings → Privacy → «Destiny 2 Profile» = Public.";
    case 33:
      return "Bungie API временно ограничил запросы. Подождите минуту.";
    case 1601:
      return "Профиль недоступен: проверьте приватность и что аккаунт существует.";
    default:
      return "";
  }
}
