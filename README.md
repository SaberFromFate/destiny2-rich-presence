# Destiny 2 · Rich Presence

[![build](https://github.com/SaberFromFate/destiny2-rich-presence/actions/workflows/build.yml/badge.svg)](https://github.com/SaberFromFate/destiny2-rich-presence/actions/workflows/build.yml)
[![release](https://img.shields.io/github/v/release/SaberFromFate/destiny2-rich-presence?label=release)](https://github.com/SaberFromFate/destiny2-rich-presence/releases)
[![platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078d4)](https://github.com/SaberFromFate/destiny2-rich-presence/releases)
[![license](https://img.shields.io/badge/license-MIT-6f42c1)](LICENSE)

Нативное десктопное приложение, которое показывает в Discord, чем вы заняты в Destiny 2:
активность, арт активности, подкласс, Свет, таймер и кнопки. Данные — из официального
Bungie API, игра не модифицируется, сторонние оверлеи не нужны.

![Приложение](assets/screenshot.png)

## Возможности

- **Живой статус активности** — название, тип и настоящий PGCR-скриншот из манифеста Bungie.
- **Страж** — подкласс с русским названием, уровень Света, класс.
- **Орбита и «вне игры»** — карточка не пустеет: показывается ключевой арт.
- **Честный таймер** — с начала активности, а не с запуска программы.
- **Вход через Bungie (OAuth)** — браузер, локальный HTTPS-callback, автоматическое
  обновление токена. Публичный профиль при этом не обязателен.
- **Резервный режим** — без OAuth, по имени `Guardian#1234`.
- **Ничего лишнего** — один процесс, кэш манифеста, переподключение к Discord.

## Установка

1. Скачайте `Destiny2-RichPresence-*-setup.exe` из [Releases](../../releases/latest).
2. Запустите установщик, при желании выберите папку.
3. Откройте приложение → вкладка **Настройки**.

Ключи хранятся в `%APPDATA%\Destiny 2 Rich Presence` и никуда не отправляются, кроме
самого Bungie API.

### Что нужно вписать

| Поле | Где взять | Обязательно |
|---|---|---|
| Discord Application ID | уже вписан | нет |
| Bungie API Key | [bungie.net/en/Application](https://www.bungie.net/en/Application) → Create New App | **да** |
| OAuth client_id / secret | там же, тип клиента **Confidential** | для входа |
| Имя стража | `Guardian#1234` | без OAuth |

Для входа через Bungie в приложении на портале укажите
**Redirect URL = `https://127.0.0.1:7778/callback`** (символ в символ), отметьте
скоупы *memberships* и *read Destiny 2*, сохраните — и жмите «Войти через Bungie».
Браузер один раз предупредит о самоподписанном сертификате локального сервера:
**Дополнительно → Перейти на 127.0.0.1**.

## Как это выглядит

```
  Играет в Destiny 2
  ┌───────────────┐
  │   скриншот    │  Королевская падаль
  │   активности  │  Призматический охотник · Свет 2020
  └───────────────┘  00:42:17
                     [Bungie.net] [Destiny 2 в Steam]
```

Имя и иконка в карточке — это Discord-приложение. Вшитый ID уже назван `Destiny 2`;
если делаете своё, назовите так же и загрузите `assets/app-icon.png`.

## Сборка из исходников

```powershell
npm install
npm start          # запуск в режиме разработки
npm run build      # NSIS-инсталлятор в dist/
```

Консольные режимы:

```powershell
npm run cli        # присутствие без окна
npm run demo       # демонстрация оформления, данные вымышленные
npm run setup      # мастер настройки в терминале (без OAuth)
```

### Самодиагностика

```powershell
npm run selftest       # интерфейс: вкладки, сохранение, старт/стоп, Discord
npm run test:service   # жизненный цикл движка и аварийные сценарии
npm run test:oauth     # локальный HTTPS-callback без реальных ключей
```

## Как устроено

```
app/
  bootstrap.cjs   точка входа, выбор папки данных (%APPDATA% для сборки)
  main.js         окно, IPC, жизненный цикл
  preload.cjs     безопасный мост в окно
  renderer/       интерфейс без сборки: HTML + CSS + JS
src/
  auth.js         OAuth Bungie: HTTPS-callback, токены, refresh
  service.js      ядро: опрос API, сборка присутствия, события
  bungie.js       клиент Bungie API (ключ + Bearer, лимитер, русские ошибки)
  destiny.js      персонаж, активность, подкласс, эмблема
  presence.js     типографика карточки Discord
  defs.js         кэш определений манифеста
  world.js        локализованные названия активностей
  subclasses.js   русские названия подклассов (сгенерировано из манифеста)
  rpc.js          Discord RPC с переподключением
```

- Профиль запрашивается компонентами `200,204,205,305`.
- Названия и арт — из манифеста: точечные запросы для предметов и одна локализованная
  таблица активностей (кэшируется, ~400 КБ) вместо таблиц на сотни мегабайт.
- Эндпоинт одиночных определений Bungie игнорирует язык, поэтому русские названия
  берутся из языковой ветки манифеста.

## Ограничения

- Размер огневой группы не показывается: Bungie не отдаёт состав отряда без дополнительных прав.
- Картинки — внешние URL Bungie; Discord проксирует их сам, загружать ассеты не нужно.
- Приложение не работает без запущенного клиента Discord.

## Лицензия

[MIT](LICENSE). Destiny 2 и все связанные материалы — собственность Bungie, Inc.
Проект неофициальный и не аффилирован с Bungie.
