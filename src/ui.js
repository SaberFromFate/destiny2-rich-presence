/**
 * Живая карточка состояния в консоли.
 * Перерисовывается на месте, не засоряя историю терминала.
 */
import { color, clock, paint, padEndVisible, visibleLength } from "./util.js";

const ELEMENT_COLORS = {
  solar: "\x1b[38;5;215m",
  arc: "\x1b[38;5;117m",
  void: "\x1b[38;5;141m",
  stasis: "\x1b[38;5;111m",
  strand: "\x1b[38;5;115m",
  prismatic: "\x1b[38;5;213m",
};

const WIDTH = 58;

export class Card {
  constructor({ enabled = true } = {}) {
    this.enabled = enabled && (Boolean(process.stdout.isTTY) || process.env.D2RP_FORCE_CARD === "1");
    this.lines = 0;
  }

  render(view) {
    const lines = this.build(view);
    if (!this.enabled) {
      if (!this.plainPrinted) {
        process.stdout.write(lines.join("\n") + "\n");
        this.plainPrinted = true;
      }
      return;
    }
    this.clear();
    process.stdout.write(lines.join("\n") + "\n");
    this.lines = lines.length;
  }

  /** Стереть карточку, чтобы напечатать что-то другое. */
  clear() {
    if (this.enabled && this.lines) {
      process.stdout.write(`\x1b[${this.lines}A\x1b[0J`);
    }
    this.lines = 0;
  }

  build({ snapshot, rpcReady, apiCalls, nextUpdateAt, profileName, error }) {
    const line = (label, value) =>
      `  ${padEndVisible(paint(color.gray, label), 13)}${value}`;
    const rule = `  ${paint(color.dimGray, "─".repeat(WIDTH))}`;

    const lines = [];
    const statusDot = rpcReady
      ? paint(color.green, "● LIVE")
      : paint(color.red, "○ OFFLINE");
    const header = `  ${paint(color.violet, "◈")} ${paint(
      color.bold + color.white,
      "DESTINY 2",
    )} ${paint(color.dim, "· RICH PRESENCE")}`;
    const pad = " ".repeat(Math.max(1, WIDTH - visibleLength(header) + 2 - visibleLength(statusDot)));
    lines.push(`${header}${pad}${statusDot}`);
    lines.push(rule);

    if (error) {
      lines.push(line("Ошибка", paint(color.red, error.split("\n")[0])));
      if (error.split("\n")[1]) lines.push(`  ${paint(color.gray, error.split("\n")[1])}`);
      lines.push(rule);
    }

    if (!snapshot) {
      lines.push(line("Страж", paint(color.dim, "определяем…")));
    } else if (snapshot.status === "offline") {
      lines.push(line("Статус", paint(color.dim, "не в игре")));
      if (snapshot.guardian) {
        lines.push(line("Страж", guardianLine(snapshot)));
      }
    } else {
      const out = snapshot.activity
        ? `  ${paint(color.dim, "·")} ${paint(color.dimGray, snapshot.activity.typeName || "")}`
        : "";
      lines.push(
        line(
          "Активность",
          snapshot.activity
            ? paint(color.gold, snapshot.activity.name) + out
            : paint(color.gold, "На орбите"),
        ),
      );
      lines.push(line("Страж", guardianLine(snapshot)));
      if (snapshot.activity?.startedAt) {
        const elapsed = Date.now() - snapshot.activity.startedAt;
        if (elapsed > 0) lines.push(line("В игре", paint(color.white, clock(elapsed))));
      }
    }

    lines.push(rule);
    lines.push(
      line(
        "Discord",
        rpcReady ? paint(color.green, "подключён") : paint(color.red, "нет связи"),
      ),
    );
    const soon = Math.max(0, Math.round((nextUpdateAt - Date.now()) / 1000));
    lines.push(
      line(
        "Bungie API",
        paint(color.dim, `${apiCalls} запросов · обновление через ${soon} с`),
      ),
    );
    if (profileName) lines.push(line("Профиль", paint(color.dim, profileName)));
    lines.push("");
    return lines;
  }
}

function guardianLine(snapshot) {
  const { guardian, subclass } = snapshot;
  const elementColor = ELEMENT_COLORS[subclass?.element?.key] ?? color.white;
  const subclassName = subclass?.name ? paint(elementColor, subclass.name) : guardian.className;
  const light = guardian.light ? paint(color.dim, ` · Свет ${guardian.light}`) : "";
  return subclassName + light;
}
