/* Окно приложения: состояние, настройки, вход в Bungie. */

const $ = (id) => document.getElementById(id);
const bridge = window.api;

let state = null;
let config = null;
let appVersion = "";
let updateUrl = "";
let busy = false;
const logLines = [];

/* ---------------- вкладки ---------------- */

function setTab(name) {
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((s) => s.classList.toggle("active", s.id === `tab-${name}`));
}

document.querySelectorAll(".nav-item").forEach((button) => {
  button.addEventListener("click", () => setTab(button.dataset.tab));
});

const startTab = new URLSearchParams(location.search).get("tab");
if (startTab) setTab(startTab);

/* ---------------- тост ---------------- */

let toastTimer = null;
function toast(message, kind = "") {
  const el = $("toast");
  el.textContent = message;
  el.className = `toast ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 4200);
}

/* ---------------- журнал ---------------- */

function addLog(message) {
  const time = new Date().toLocaleTimeString("ru-RU", { hour12: false });
  logLines.push({ time, message: String(message) });
  if (logLines.length > 400) logLines.shift();

  $("log-strip").textContent = logLines.slice(-3).map((l) => `· ${l.message}`).join("\n") || "Пока тихо.";

  const full = $("log-full");
  full.innerHTML = "";
  for (const line of logLines) {
    const row = document.createElement("div");
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = line.time;
    row.append(t, document.createTextNode(line.message));
    full.append(row);
  }
  full.scrollTop = full.scrollHeight;
}

$("btn-clear-log").addEventListener("click", () => {
  logLines.length = 0;
  $("log-full").innerHTML = "";
  $("log-strip").textContent = "Пока тихо.";
});

/* ---------------- конфигурация ---------------- */

async function loadConfig() {
  const result = await bridge.getConfig();
  config = result.config;
  appVersion = result.version ?? "";
  $("version-label").textContent = appVersion ? `версия ${appVersion}` : "версия —";
  fillForm(config);
  updateAuthUi();
}

function fillForm(c) {
  $("in-api-key").value = c.bungieApiKey ?? "";
  $("in-oauth-id").value = c.oauth?.clientId ?? "";
  $("in-oauth-secret").value = c.oauth?.clientSecret ?? "";
  $("in-oauth-redirect").value = c.oauth?.redirectUrl ?? "https://127.0.0.1:7778/callback";
  $("in-guardian").value = c.bungieName ?? "";
  $("in-interval").value = c.updateIntervalSec ?? 25;
  $("in-language").value = c.language ?? "ru";
  $("in-buttons").checked = c.buttons !== false;
  $("in-join-button").checked = c.joinButton !== false;
  $("in-autostart").checked = c.autoStart !== false;
  $("in-launch-at-login").checked = c.launchAtLogin === true;
  $("in-close-to-tray").checked = c.closeToTray !== false;
  $("in-profile-url").value = c.profileUrl ?? "";
  $("btn-save").disabled = true;
  $("save-state").textContent = "Изменения сохраняются в config.json";

  // Если ключи не вшиты (сборка без секретов) — сразу показываем поля для своих.
  if (!c.bungieApiKey) {
    $("advanced-body").classList.remove("hidden");
    $("btn-advanced").textContent = "Скрыть свои ключи";
  }
}

function collectForm() {
  return {
    bungieApiKey: $("in-api-key").value.trim(),
    bungieName: $("in-guardian").value.trim(),
    oauth: {
      clientId: $("in-oauth-id").value.trim(),
      clientSecret: $("in-oauth-secret").value.trim(),
      redirectUrl: $("in-oauth-redirect").value.trim(),
    },
    updateIntervalSec: Number($("in-interval").value) || 25,
    language: $("in-language").value,
    buttons: $("in-buttons").checked,
    joinButton: $("in-join-button").checked,
    autoStart: $("in-autostart").checked,
    launchAtLogin: $("in-launch-at-login").checked,
    closeToTray: $("in-close-to-tray").checked,
    profileUrl: $("in-profile-url").value.trim(),
  };
}

function markDirty() {
  $("btn-save").disabled = false;
  $("save-state").textContent = "Есть несохранённые изменения";
}

document.querySelectorAll("#tab-settings input, #tab-settings select").forEach((el) => {
  el.addEventListener("input", () => {
    markDirty();
    if (el.id.startsWith("in-oauth")) updateAuthUi();
  });
});

$("btn-save").addEventListener("click", async () => {
  if (busy) return;
  busy = true;
  $("btn-save").disabled = true;
  try {
    const result = await bridge.saveConfig(collectForm());
    if (!result.ok) throw new Error(result.error);
    $("save-state").textContent = "Сохранено";
    toast("Настройки сохранены", "ok");
    await loadConfig();
  } catch (error) {
    toast(error.message, "error");
    $("btn-save").disabled = false;
  } finally {
    busy = false;
  }
});

$("btn-open-data").addEventListener("click", () => bridge.openData());

$("btn-check-updates").addEventListener("click", (event) => {
  const button = event.currentTarget;
  withBusy(button, async () => {
    const result = await bridge.checkUpdates();
    if (!result.ok) throw new Error(result.error);
    const install = $("btn-install-update");
    const download = $("btn-download-update");
    if (result.available) {
      updateUrl = result.url;
      install.classList.remove("hidden");
      install.textContent = `Установить ${result.latest}`;
      download.classList.remove("hidden");
      $("update-state").textContent = `Доступна версия ${result.latest} (у вас ${result.current}).`;
      toast(`Доступна версия ${result.latest}`, "ok");
    } else {
      updateUrl = "";
      install.classList.add("hidden");
      download.classList.add("hidden");
      $("update-state").textContent = `У вас последняя версия — ${result.current}.`;
      toast("Обновлений нет", "ok");
    }
  });
});

$("btn-install-update").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  $("update-state").textContent = "Подготовка обновления…";
  const result = await bridge.installUpdate();
  if (!result.ok) {
    button.disabled = false;
    $("update-state").textContent = result.error;
    toast(result.error, "error");
  }
});

$("btn-download-update").addEventListener("click", () => {
  if (updateUrl) bridge.openExternal(updateUrl);
});

bridge.onUpdateProgress((progress) => {
  if (progress.phase === "downloading") {
    $("update-state").textContent = `Скачивание обновления… ${progress.percent ?? 0}%`;
  } else if (progress.phase === "ready") {
    $("update-state").textContent = "Обновление скачано, устанавливаю…";
  } else if (progress.phase === "error") {
    $("btn-install-update").disabled = false;
    $("update-state").textContent = `Ошибка обновления: ${progress.error}`;
  }
});

document.querySelectorAll("[data-open]").forEach((link) => {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    bridge.openExternal(link.dataset.open);
  });
});

$("copy-redirect").addEventListener("click", async (event) => {
  event.preventDefault();
  const value = $("in-oauth-redirect").value.trim();
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const area = document.createElement("textarea");
    area.value = value;
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  toast("Redirect URL скопирован", "ok");
});

/* ---------------- авторизация ---------------- */

let authState = { configured: false, linked: false };

function updateAuthUi() {
  const id = $("in-oauth-id").value.trim();
  const secret = $("in-oauth-secret").value.trim();
  const configured = Boolean(id && secret);
  const linked = Boolean(authState.linked);

  const badge = $("auth-badge");
  if (linked) {
    badge.textContent = "подключено";
    badge.className = "badge ok";
  } else if (configured) {
    badge.textContent = "готово к входу";
    badge.className = "badge";
  } else {
    badge.textContent = "не настроено";
    badge.className = "badge";
  }

  $("btn-logout").hidden = !linked;
  $("btn-login").textContent = linked ? "Переподключить Bungie" : "Войти через Bungie";

  const member = state?.membership?.displayName;
  $("auth-sub").textContent = linked
    ? `Вошли${member ? ` как ${member}` : ""}. Токен обновляется автоматически.`
    : "OAuth-токен обновляется автоматически, вход — один раз";
}

async function withBusy(button, task) {
  if (busy) return;
  busy = true;
  const label = button?.textContent;
  if (button) {
    button.disabled = true;
    button.textContent = "Подождите…";
  }
  try {
    await task();
  } catch (error) {
    toast(error.message, "error");
  } finally {
    busy = false;
    if (button) {
      button.disabled = false;
      button.textContent = label;
    }
    updateAuthUi();
  }
}

$("btn-login").addEventListener("click", (event) => {
  const button = event.currentTarget;
  withBusy(button, async () => {
    // Сначала сохраняем OAuth-поля, иначе сервис их не увидит.
    const saved = await bridge.saveConfig(collectForm());
    if (!saved.ok) throw new Error(saved.error);
    await loadConfig();
    const result = await bridge.login();
    if (!result.ok) throw new Error(result.error);
    toast("Вход выполнен", "ok");
  });
});

$("btn-logout").addEventListener("click", (event) => {
  withBusy(event.currentTarget, async () => {
    await bridge.logout();
    authState = { ...authState, linked: false };
    updateAuthUi();
    toast("Токен удалён");
  });
});

$("btn-manual-code").addEventListener("click", (event) => {
  event.preventDefault();
  $("manual-code").classList.toggle("hidden");
});

const advancedButton = $("btn-advanced");
advancedButton.addEventListener("click", (event) => {
  event.preventDefault();
  $("advanced-body").classList.toggle("hidden");
  advancedButton.textContent = $("advanced-body").classList.contains("hidden")
    ? "Свои ключи Bungie"
    : "Скрыть свои ключи";
});

$("btn-submit-code").addEventListener("click", (event) => {
  const code = $("in-manual-code").value.trim();
  if (!code) {
    toast("Вставьте код из адресной строки", "error");
    return;
  }
  withBusy(event.currentTarget, async () => {
    const saved = await bridge.saveConfig(collectForm());
    if (!saved.ok) throw new Error(saved.error);
    await loadConfig();
    const result = await bridge.loginWithCode(code);
    if (!result.ok) throw new Error(result.error);
    $("in-manual-code").value = "";
    toast("Вход выполнен", "ok");
  });
});

/* ---------------- запуск / остановка ---------------- */

$("toggle-btn").addEventListener("click", async (event) => {
  if (busy) return;
  const button = event.currentTarget;
  const running = Boolean(state?.running);
  busy = true;
  button.disabled = true;
  try {
    const result = running ? await bridge.stop() : await bridge.start();
    if (!result.ok) throw new Error(result.error);
  } catch (error) {
    toast(error.message, "error");
  } finally {
    busy = false;
    button.disabled = false;
    render();
  }
});

/* ---------------- отрисовка ---------------- */

function fmtClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = String(Math.floor(total / 3600)).padStart(2, "0");
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

function setDot(id, on) {
  const line = $(id)?.parentElement;
  line?.classList.toggle("on", Boolean(on));
}

function render() {
  const running = Boolean(state?.running);
  const rpcReady = Boolean(state?.rpcReady);
  const snapshot = state?.snapshot ?? null;
  const presence = state?.presence ?? null;

  const pill = $("conn-pill");
  if (running && rpcReady) {
    pill.className = "pill live";
    pill.innerHTML = '<i class="dot"></i><span>в эфире</span>';
  } else if (running) {
    pill.className = "pill err";
    pill.innerHTML = '<i class="dot"></i><span>Discord недоступен</span>';
  } else {
    pill.className = "pill";
    pill.innerHTML = '<i class="dot"></i><span>остановлено</span>';
  }

  $("toggle-btn").textContent = running ? "Остановить" : "Запустить";

  const art = state?.previewImage || (presence?.assets?.large_image?.startsWith("http") ? presence.assets.large_image : null);
  const artEl = $("card-art");
  const cardEl = $("presence-card");
  cardEl.classList.toggle("no-art", !art);
  if (art) {
    artEl.style.backgroundImage = `url("${art}")`;
  } else {
    artEl.style.backgroundImage = "";
  }

  const gameClosed = running && snapshot?.status === "offline";
  $("card-details").textContent = presence?.details ?? (gameClosed ? "Вне игры" : running ? "Ожидание данных…" : "Вне игры");
  $("card-state").textContent = presence?.state ?? (gameClosed ? "Destiny 2 закрыта — статус снят" : running ? "—" : "Присутствие не запущено");

  const typeName = snapshot?.activity?.typeName ?? "";
  const chip = $("card-type");
  chip.textContent = typeName;
  chip.classList.toggle("hidden", !typeName);

  const box = $("card-buttons");
  box.innerHTML = "";
  for (const button of presence?.buttons ?? []) {
    const el = document.createElement("button");
    el.className = "card-btn";
    el.textContent = button.label;
    el.addEventListener("click", () => bridge.openExternal(button.url));
    box.append(el);
  }

  const guardian = snapshot?.guardian;
  $("st-guardian").textContent = state?.membership?.displayName ?? "—";
  $("st-subclass").textContent = snapshot?.subclass?.name ?? "—";
  $("st-light").textContent = guardian?.light ? String(guardian.light) : "—";
  $("st-activity").textContent = snapshot?.activity?.name ?? (snapshot?.status === "orbit" ? "Орбита" : "—");
  $("st-calls").textContent = String(state?.apiCalls ?? 0);
  $("st-discord").textContent = rpcReady ? "подключён" : running ? "нет связи" : "—";

  const hint = $("hint-box");
  if (state?.error) {
    hint.classList.remove("hidden");
    hint.textContent = state.error;
  } else if (!config?.bungieApiKey) {
    hint.classList.remove("hidden");
    hint.textContent = "Заполните настройки — API-ключ Bungie и вход в аккаунт.";
  } else {
    hint.classList.add("hidden");
  }

  setDot("dot-discord", rpcReady);
  setDot("dot-auth", state?.auth?.linked);

  authState = state?.auth ?? authState;
  updateAuthUi();
  tickClock();
}

function tickClock() {
  const start = state?.presence?.startTimestamp;
  $("card-timer").textContent = start ? fmtClock(Date.now() - start) : "";

  const next = state?.nextUpdateAt;
  $("st-next").textContent =
    state?.running && next ? `через ${Math.max(0, Math.round((next - Date.now()) / 1000))} с` : "—";
}

/* ---------------- подписки ---------------- */

bridge.onState((next) => {
  state = next;
  render();
});

bridge.onLog((message) => addLog(message));

setInterval(tickClock, 1000);

loadConfig()
  .then(async () => {
    state = await bridge.getState();
    render();
    addLog("Приложение запущено.");
  })
  .catch((error) => toast(error.message, "error"));
