/**
 * Защита от «мигания» активности в Bungie API.
 *
 * Bungie иногда отдаёт предыдущую активность уже после смены на новую, из-за
 * чего карточка в Discord откатывается назад. Запоминаем текущую и предыдущую
 * активность: возврат предыдущей в течение двух минут после смены игнорируется.
 * Дополнительно отсекаем ответы с более ранней датой старта.
 *
 * Состояние хранится вне модуля (в объекте state), чтобы модуль был чистым.
 */
export const ACTIVITY_ROLLBACK_MS = 120_000;

/**
 * @param {{ current: object|null, previous: object|null, changedAt: number }} state
 * @param {object} snapshot свежий снимок из getSnapshot()
 * @param {{ now?: number, log?: (message: string) => void }} options
 * @returns {object} снимок, который нужно показать
 */
export function stabilizeActivity(state, snapshot, { now = Date.now(), log } = {}) {
  if (snapshot.status !== "activity" || !snapshot.activity) {
    // На орбите и выборе персонажа «предыдущую» активность не защищаем:
    // после возврата в мир это уже может быть настоящий переход.
    state.previous = null;
    return snapshot;
  }

  const startedAt = Number(snapshot.activity.startedAt) || 0;
  const current = state.current;

  if (!current) {
    state.current = snapshot;
    state.changedAt = now;
    return snapshot;
  }

  // Смена персонажа — всегда настоящая смена, а не откат Bungie:
  // у другого персонажа своя активность и своя история, защиту сбрасываем.
  const sameCharacter =
    !current.guardian?.id ||
    !snapshot.guardian?.id ||
    String(current.guardian.id) === String(snapshot.guardian.id);
  if (!sameCharacter) {
    state.previous = null;
    state.current = snapshot;
    state.changedAt = now;
    return snapshot;
  }

  const sameActivity = Number(current.activity.hash) === Number(snapshot.activity.hash);
  if (sameActivity) {
    // Та же активность — просто обновляем снимок (состав, этап).
    state.current = snapshot;
    return snapshot;
  }

  const switchedRecently = now - state.changedAt < ACTIVITY_ROLLBACK_MS;
  const isPrevious =
    state.previous && Number(state.previous.activity.hash) === Number(snapshot.activity.hash);

  if (switchedRecently && isPrevious) {
    log?.(
      `Bungie вернул предыдущую активность «${snapshot.activity.name}» — оставляю «${current.activity.name}».`,
    );
    return current;
  }

  const currentStartedAt = Number(current.activity.startedAt) || 0;
  if (switchedRecently && startedAt > 0 && currentStartedAt > 0 && startedAt < currentStartedAt) {
    log?.(
      `Bungie вернул устаревшую активность «${snapshot.activity.name}» — оставляю «${current.activity.name}».`,
    );
    return current;
  }

  // Настоящая смена: запоминаем, откуда ушли.
  state.previous = current;
  state.current = snapshot;
  state.changedAt = now;
  return snapshot;
}
