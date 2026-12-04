/**
 * Локальная проверка: запущена ли Destiny 2.
 * Нужна, потому что Bungie API может ещё несколько минут отдавать орбиту
 * после выхода из игры. Проверка кэшируется, чтобы не запускать tasklist зря.
 */
import { execFileSync } from "node:child_process";

const CACHE_MS = 3000;
let checkedAt = 0;
let running = false;

/**
 * @param {{ fresh?: boolean }} options fresh — игнорировать кэш и перепроверить
 * прямо сейчас (нужно, чтобы отличить реальный выход из игры от случайного
 * пропуска процесса в одном ответе tasklist).
 */
export function isDestinyRunning({ fresh = false } = {}) {
  // Не Windows — не можем проверить; не мешаем работе через API.
  if (process.platform !== "win32") return true;

  const now = Date.now();
  if (!fresh && now - checkedAt < CACHE_MS) return running;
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
 * смены активности. Вызывается редко, поэтому запуск PowerShell не мешает
 * обычному тику.
 *
 * Get-Process иногда не отдаёт StartTime (защищённый процесс, гонка при
 * старте игры), поэтому есть запасной путь через WMI и повтор. Если и это
 * не сработало — возвращаем 0: вызывающий код попробует ещё раз позже,
 * а не зафиксирует неверный таймер навсегда.
 * @returns {number} метка времени в мс или 0, если узнать не удалось
 */
export function getDestinyStartTime() {
  if (process.platform !== "win32") return 0;

  const script = [
    "$ErrorActionPreference = 'Stop'",
    "try {",
    "  $p = Get-Process destiny2 -ErrorAction Stop | Sort-Object StartTime | Select-Object -First 1",
    "  if ($p) { $p.StartTime.ToUniversalTime().ToString('o') }",
    "} catch {",
    "  $c = Get-CimInstance Win32_Process -Filter \"Name='destiny2.exe'\" -ErrorAction SilentlyContinue | Sort-Object CreationDate | Select-Object -First 1",
    "  if ($c) { $c.CreationDate.ToUniversalTime().ToString('o') }",
    "}",
  ].join("; ");

  // Две попытки: первый запуск PowerShell после старта игры бывает медленным.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const output = execFileSync(
        "powershell",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { encoding: "utf8", windowsHide: true, timeout: 12_000 },
      );
      const startedAt = Date.parse(String(output).trim());
      if (Number.isFinite(startedAt) && startedAt > 0) return startedAt;
    } catch {
      /* пробуем ещё раз */
    }
  }
  return 0;
}
