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

/**
 * Время запуска destiny2.exe — таймер в профиле считается от него, а не от
 * смены активности. Вызывается один раз за сессию игры, поэтому запуск
 * PowerShell не мешает обычному тику.
 * @returns {number} метка времени в мс или 0, если узнать не удалось
 */
export function getDestinyStartTime() {
  if (process.platform !== "win32") return 0;
  try {
    const output = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$p = Get-Process destiny2 -ErrorAction SilentlyContinue | Sort-Object StartTime | Select-Object -First 1; if ($p) { $p.StartTime.ToUniversalTime().ToString('o') }",
      ],
      { encoding: "utf8", windowsHide: true, timeout: 8000 },
    );
    const startedAt = Date.parse(String(output).trim());
    return Number.isFinite(startedAt) ? startedAt : 0;
  } catch {
    return 0;
  }
}
