import assert from "node:assert/strict";
import { createActivityState, stabilizeActivity } from "../src/activity-cache.js";

const snap = (hash, name, startedAt, guardianId = "g1") => ({
  status: "activity",
  guardian: { id: guardianId },
  activity: { hash, name, startedAt },
});
const orbit = (guardianId = "g1") => ({ status: "orbit", guardian: { id: guardianId }, activity: null });
const select = (guardianId = "g1") => ({
  status: "characterSelect",
  guardian: { id: guardianId },
  activity: null,
});

const t0 = 1_800_000_000_000;

// 1. Первая активность B.
let state = createActivityState();
let shown = stabilizeActivity(state, snap(2, "B", t0), { now: t0 });
assert.equal(shown.activity.name, "B");

// 2. Смена на A через 10 секунд — принимается.
shown = stabilizeActivity(state, snap(1, "A", t0 + 10_000), { now: t0 + 10_000 });
assert.equal(shown.activity.name, "A");

// 3. Возврат предыдущей B через 40 секунд — игнорируется.
shown = stabilizeActivity(state, snap(2, "B", t0), { now: t0 + 50_000 });
assert.equal(shown.activity.name, "A", "B must be ignored");

// 4. Та же A обновляет снимок.
shown = stabilizeActivity(state, snap(1, "A", t0 + 10_000), { now: t0 + 55_000 });
assert.equal(shown.activity.name, "A");

// 5. Старая B мелькает несколько раз подряд — каждый раз игнорируется.
for (let i = 0; i < 5; i += 1) {
  shown = stabilizeActivity(state, snap(2, "B", t0), { now: t0 + 60_000 + i * 15_000 });
  assert.equal(shown.activity.name, "A", `repeat ${i}: stale B must stay hidden`);
}

// 6. Орбита не сбрасывает защиту.
stabilizeActivity(state, orbit(), { now: t0 + 100_000 });
shown = stabilizeActivity(state, snap(2, "B", t0), { now: t0 + 115_000 });
assert.notEqual(shown.status, "activity", "stale B right after orbit must not appear");

// 7. Выбор персонажа тоже не сбрасывает защиту (Steam пустой статус на загрузке).
stabilizeActivity(state, select(), { now: t0 + 130_000 });
shown = stabilizeActivity(state, snap(2, "B", t0), { now: t0 + 145_000 });
assert.notEqual(shown.status, "activity", "stale B after character select must not appear");

// 8. Промежуточная третья активность не «легализует» старую B.
shown = stabilizeActivity(state, snap(3, "C", t0 + 150_000), { now: t0 + 150_000 });
assert.equal(shown.activity.name, "C");
shown = stabilizeActivity(state, snap(2, "B", t0), { now: t0 + 160_000 });
assert.equal(shown.activity.name, "C", "stale B must not come back after C");

// 9. Настоящий повторный заход в B — с новым временем старта — принимается.
shown = stabilizeActivity(state, snap(2, "B", t0 + 200_000), { now: t0 + 200_000 });
assert.equal(shown.activity.name, "B", "real re-entry with a newer start is accepted");

// 10. Новая, никогда не виденная активность принимается даже с более старым
// временем старта (заход в уже идущую активность).
state = createActivityState();
stabilizeActivity(state, snap(10, "Долгая", t0 + 500_000), { now: t0 + 500_000 });
shown = stabilizeActivity(state, snap(11, "В процессе", t0 + 100_000), { now: t0 + 520_000 });
assert.equal(shown.activity.name, "В процессе", "join-in-progress must be accepted");

// 11. Смена персонажа сбрасывает историю: та же активность другого стража видна.
state = createActivityState();
stabilizeActivity(state, snap(20, "Старая", t0, "g1"), { now: t0 });
shown = stabilizeActivity(state, snap(21, "Новая", t0 + 10_000, "g1"), { now: t0 + 10_000 });
assert.equal(shown.activity.name, "Новая");
shown = stabilizeActivity(state, snap(20, "Старая", t0, "g2"), { now: t0 + 20_000 });
assert.equal(shown.activity.name, "Старая", "character change resets history");

// 12. Первая активность сессии, если её время старта испорчено, всё равно видна.
state = createActivityState();
shown = stabilizeActivity(state, snap(30, "Старт", 0), { now: t0 });
assert.equal(shown.activity.name, "Старт");

console.log("activity-cache: all checks passed");
