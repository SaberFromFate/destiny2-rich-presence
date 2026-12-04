/**
 * Защита от «мигания» активности в Bungie API.
 *
 * Bungie иногда отдаёт старую активность уже после смены на новую (и особенно
 * после загрузки, выхода на орбиту или экрана выбора персонажа), из-за чего
 * карточка в Discord откатывается назад. Одна и та же старая активность могла
 * мелькать несколько раз, потому что прежняя защита сбрасывалась при каждом
 * переходе на орбиту/выбор персонажа и помнила только одну предыдущую
 * активность.
 *
 * Теперь на всю игровую сессию (до смены персонажа или перезапуска игры)
 * запоминается история активностей, с которых мы ушли. Любая активность из
 * этой истории игнорируется, пока Bungie не пришлёт её с более новым временем
 * старта — это и есть настоящий повторный заход.
 *
 * Состояние хранится вне модуля (в объекте state), чтобы модуль был чистым.
 */
export const ACTIVITY_ROLLBACK_MS = 120_000;

/** Новый заход в ту же активность отличается временем старта минимум на это. */
const RESTART_TOLERANCE_MS = 1000;
/** Границы истории: сессия может идти долго, но память не должна расти. */
const HISTORY_LIMIT = 40;
const HISTORY_TTL_MS = 3 * 3_600_000;

/** Начальное состояние кэша. */
export function createActivityState() {
  return {
    current: null,
    previous: null,
    changedAt: 0,
    characterId: null,
    lastSnapshot: null,
    history: [],
  };
}

/**
 * @param {ReturnType<typeof createActivityState>} state
 * @param {object} snapshot свежий снимок из getSnapshot()
 * @param {{ now?: number, log?: (message: string) => void }} options
 * @returns {object} снимок, который нужно показать
 */
export function stabilizeActivity(state, snapshot, { now = Date.now(), log } = {}) {
  if (!Array.isArray(state.history)) state.history = [];

  const guardianId = snapshot?.guardian?.id ? String(snapshot.guardian.id) : "";
  // Смена персонажа — другая история и другие активности.
  if (guardianId && state.characterId && guardianId !== state.characterId) {
    resetHistory(state);
    state.characterId = guardianId;
  } else if (guardianId && !state.characterId) {
    state.characterId = guardianId;
  }

  if (snapshot?.status !== "activity" || !snapshot.activity) {
    // Орбита и выбор персонажа: активности больше нет, но историю не теряем.
    // Сразу после загрузки Bungie может вернуть активность прошлой сессии —
    // она не должна мелькнуть на карточке.
    state.current = null;
    state.lastSnapshot = snapshot;
    return snapshot;
  }

  const hash = Number(snapshot.activity.hash);
  const startedAt = Number(snapshot.activity.startedAt) || 0;

  // Та же активность — просто обновляем снимок (состав, этап, отряд).
  if (state.current && Number(state.current.activity?.hash) === hash) {
    state.current = snapshot;
    state.lastSnapshot = snapshot;
    return snapshot;
  }

  pruneHistory(state, now);

  const known = state.history.find((entry) => entry.hash === hash);
  if (known) {
    // Активность, с которой мы уже ушли. Настоящий повторный заход отличим
    // по более новому времени старта, иначе это запоздавший ответ Bungie.
    const restarted =
      startedAt > 0 && startedAt > Number(known.startedAt || 0) + RESTART_TOLERANCE_MS;
    if (!restarted) {
      const shown = state.current?.activity?.name;
      log?.(
        `Bungie вернул старую активность «${snapshot.activity.name}»` +
          (shown ? ` — оставляю «${shown}».` : " — показываю прежнее состояние."),
      );
      // Если показать нечего (например, мы на орбите), остаётся последний
      // нормальный снимок, а не устаревшая активность.
      const fallback = state.current ?? state.lastSnapshot ?? snapshot;
      state.lastSnapshot = fallback;
      return fallback;
    }
    // Это действительно новый заход — активность снова становится текущей.
    removeFromHistory(state, hash);
  }

  // Настоящая смена: запоминаем, откуда ушли.
  if (state.current?.activity) {
    const previousActivity = state.current.activity;
    const previousHash = Number(previousActivity.hash);
    const previousStartedAt = Number(previousActivity.startedAt) || 0;
    const existing = state.history.find((entry) => entry.hash === previousHash);
    if (existing) {
      existing.startedAt = Math.max(Number(existing.startedAt) || 0, previousStartedAt);
      existing.lastSeenAt = now;
    } else {
      state.history.push({ hash: previousHash, startedAt: previousStartedAt, lastSeenAt: now });
    }
    state.previous = state.current;
    state.changedAt = now;
  }

  state.current = snapshot;
  state.lastSnapshot = snapshot;
  return snapshot;
}

function resetHistory(state) {
  state.current = null;
  state.previous = null;
  state.changedAt = 0;
  state.lastSnapshot = null;
  state.history = [];
}

function removeFromHistory(state, hash) {
  state.history = state.history.filter((entry) => entry.hash !== hash);
}

function pruneHistory(state, now) {
  state.history = state.history
    .filter((entry) => now - Number(entry.lastSeenAt || 0) < HISTORY_TTL_MS)
    .slice(-HISTORY_LIMIT);
}
