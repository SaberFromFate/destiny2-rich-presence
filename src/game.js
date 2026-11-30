/**
 * Локальная проверка: запущена ли Destiny 2.
 * Нужна, потому что Bungie API может ещё несколько минут отдавать орбиту
 * после выхода из игры. Проверка кэшируется, чтобы не запускать tasklist зря.
 */
import { execFileSync } from "node:child_process";

const CACHE_MS = 3000;
let checkedAt = 0;
let running = false;

export function isDestinyRunning() {
  // Не Windows — не можем проверить; не мешаем работе через API.
  if (process.platform !== "win32") return true;

  const now = Date.now();
  if (now - checkedAt < CACHE_MS) return running;
  checkedAt = now;
  running = false;
  try {
    const list = execFileSync("tasklist", ["/FI", "IMAGENAME eq destiny2.exe", "/NH"], {
      encoding: "utf8",
      windowsHide: true,
    });
    running = /destiny2\.exe/i.test(list);
  } catch {
    running = false;
  }
  return running;
}
