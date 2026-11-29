/**
 * Мелкие утилиты: ANSI-цвета, работа со строками и временем.
 * Без внешних зависимостей, чтобы проект оставался лёгким.
 */

const ESC = "\x1b[";

export const color = {
  reset: `${ESC}0m`,
  bold: `${ESC}1m`,
  dim: `${ESC}2m`,
  cyan: `${ESC}38;5;80m`,
  violet: `${ESC}38;5;141m`,
  gold: `${ESC}38;5;179m`,
  green: `${ESC}38;5;114m`,
  red: `${ESC}38;5;203m`,
  gray: `${ESC}38;5;245m`,
  dimGray: `${ESC}38;5;240m`,
  white: `${ESC}38;5;253m`,
};

const ANSI_RE = /\x1b\[[0-9;]*m/g;

export const paint = (code, text) => `${code}${text}${color.reset}`;
export const stripAnsi = (text) => String(text).replace(ANSI_RE, "");
export const visibleLength = (text) => [...stripAnsi(text)].length;

/** Обрезка строки по количеству видимых символов (Discord лимитирует 128). */
export function truncate(text, max) {
  const chars = [...String(text ?? "")];
  if (chars.length <= max) return chars.join("");
  return chars.slice(0, Math.max(0, max - 1)).join("").trimEnd() + "…";
}

/** Дополняет строку справа с учётом ANSI-кодов. */
export function padEndVisible(text, width) {
  const len = visibleLength(text);
  return len >= width ? text : text + " ".repeat(width - len);
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Миллисекунды -> "01:23:45". */
export function clock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

/** Относительное время: "12 с назад", "3 мин назад". */
export function ago(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec} с назад`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} мин назад`;
  return `${Math.round(min / 60)} ч назад`;
}

/** Безопасный разбор даты Bungie (ISO-строка) в миллисекунды. */
export function parseDate(value) {
  const time = Date.parse(value ?? "");
  return Number.isFinite(time) ? time : 0;
}

/** Полный URL картинки Bungie по относительному пути из манифеста. */
export const BUNGIE_ROOT = "https://www.bungie.net";
export function bungieImage(path) {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  return BUNGIE_ROOT + (path.startsWith("/") ? path : `/${path}`);
}
