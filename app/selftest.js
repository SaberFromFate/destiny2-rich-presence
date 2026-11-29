/*
 * Самодиагностика интерфейса: выполняется внутри окна (executeJavaScript).
 * Возвращает список проверок — их печатает main-процесс.
 */
(async () => {
  const results = [];
  const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);

  try {
    await wait(600);

    const config = await window.api.getConfig();
    check("конфиг читается", Boolean(config?.config), config?.paths?.config);
    check("ключ Bungie на месте", Boolean(config?.config?.bungieApiKey));

    check("вкладок три", document.querySelectorAll(".nav-item").length === 3);
    check("настройки Discord убраны", !$("in-client-id") && !$("btn-test-discord"));
    check("пункт автозапуска есть", Boolean($("in-launch-at-login")));
    check("пункт трея есть", Boolean($("in-close-to-tray")));
    check("пункт «Присоединиться» есть", Boolean($("in-join-button")));
    check("статус «вне игры» убран", !$("in-offline"));

    // переключение вкладок
    document.querySelector('[data-tab="settings"]').click();
    await wait(120);
    check("вкладка настроек открывается", $("tab-settings").classList.contains("active"));
    document.querySelector('[data-tab="overview"]').click();
    await wait(120);
    check("возврат на обзор", $("tab-overview").classList.contains("active"));

    // сохранение настроек (не меняем текущий интервал пользователя)
    const saved = await window.api.saveConfig({
      updateIntervalSec: config?.config?.updateIntervalSec,
    });
    check("настройки сохраняются", saved.ok, saved.error ?? "");

    // запуск присутствия
    const started = await window.api.start();
    check("присутствие запускается", started.ok, started.error ?? "");
    await wait(2000);

    const state = await window.api.getState();
    check("состояние running", state?.running === true, state?.phase);
    check("снимок профиля есть", Boolean(state?.snapshot), state?.snapshot?.status);
    check("боевая группа посчитана", Number.isFinite(state?.snapshot?.fireteam), String(state?.snapshot?.fireteam));
    check("лимит группы известен", Number(state?.snapshot?.maxFireteam) > 0, String(state?.snapshot?.maxFireteam));
    check("лимит группы известен", Number.isFinite(state?.snapshot?.maxFireteam) && state.snapshot.maxFireteam > 0, String(state?.snapshot?.maxFireteam));
    check("присутствие собрано", Boolean(state?.presence?.details), state?.presence?.details);
    check("карточка обновилась", $("card-details").textContent !== "Вне игры" && $("card-details").textContent !== "Ожидание данных…", $("card-details").textContent);
    check("страж в карточке", $("st-guardian").textContent !== "—", $("st-guardian").textContent);

    // стоп
    const stopped = await window.api.stop();
    check("присутствие останавливается", stopped.ok, stopped.error ?? "");
    await wait(400);
    const after = await window.api.getState();
    check("running=false после стопа", after?.running === false);
    check("карточка сброшена", $("card-state").textContent === "Присутствие не запущено", $("card-state").textContent);
  } catch (error) {
    check("исключение", false, error.message);
  }

  return results;
})();
