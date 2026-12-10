# Контракт для лоадера

Що потрібно лоадеру (окремий репозиторій) від бекенду. Джерело правди — код модуля [`loader`](../../src/modules/loader/) і [`license-key.ts`](../../src/shared/license-key.ts). Повний контракт обох сторін з форматами файлів і поведінкою клієнта веде власник у репозиторії програми (`verse3_oh/docs/loader_api.md`, v2 від 2026-12-09); тут — те, що реалізує сервер.

## Коротко

Покупець завантажує з сайту лише лоадер і вводить ключ. Далі лоадер сам: оновлює себе, перевіряє ключ і відкриває сесію, ставить і оновлює програму під свою відеокарту (качає лише змінені файли), завантажує готові моделі (ключ Ready Engine відкриває всі) і запускає програму. Програма тримає сесію пульсом.

```
лоадер    GET  /loader/version          свіжий лоадер? ні → GET /loader/self, замінити себе
          (покупцю: https://neuzeta.com/download → 302 на /api/v1/loader/self, посилання в листах)
          POST /loader/handshake        ключ + HWID → токен сесії, продукт, строк
          GET  /loader/manifest         файли програми під цю відеокарту + усі готові моделі (Ready Engine)
          GET  /loader/blobs/:sha256    лише відсутні або змінені файли
програма  POST /loader/keys             ключ розшифрування моделі (лише в пам'яті)
          POST /loader/heartbeat        раз на heartbeat_sec
          POST /loader/logout           при виході
```

Без токена працюють лише `version`, `self` і `handshake`; решта — з `Authorization: Bearer <session_token>`.

## Формат ключа

`<PP>-XXXX-XXXX-XXXX`, де `X` — великі hex-символи, а `PP` — продукт:

| Префікс | Що це                                     | `tier`         |
| :------ | :---------------------------------------- | :------------- |
| `EN`    | Engine: без готових моделей               | `ENGINE`       |
| `RE`    | Ready Engine: усі готові моделі всіх ігор | `READY_ENGINE` |
| `APP`   | старі ключі                               | `ENGINE`       |

Рішення власника продукту (2026-12-10): **один ключ Ready Engine на всі моделі**, гру більше не обирають ні покупець, ні адмін. Ключі Ready Engine завжди `RE-`. Ключі з префіксом гри (`OW-`, `RW-`, `AL-`) у бойову базу так і не потрапили, тож їх прибрано зовсім: міграція 009 видалила колонки `model` з `orders` і `licenses`.

Код гри моделі (`game` у `POST /admin/loader/models`, `loader_models.game`) — 2–8 великих літер або цифр (`OW`, `RW`, `AL`, `CD`, …): модель нової гри публікується без міграції. Код лише групує моделі для публікації (одна поточна модель на гру); ключ Ready Engine відкриває моделі всіх ігор.

Префікс зручний для людей. Що дозволено, сервер і лоадер вирішують **за `tier`**, а не за префіксом.

## Handshake

`POST /api/v1/loader/handshake`, тіло `{ "license_key": "RE-1A2B-3C4D-5E6F", "hwid": "...", "loader_version": "0.2" }` (`hwid`: 8–128 символів `A-Z a-z 0-9 : _ -`; `loader_version` надсилає кожен лоадер v2).

Відповідь `200`:

```json
{
  "status": "OK",
  "action": "BOUND",
  "tier": "READY_ENGINE",
  "expires_at": "2027-01-06T10:00:00.000Z",
  "session_token": "43 символи base64url",
  "heartbeat_sec": 30,
  "session_timeout_sec": 90
}
```

- `action`: `BOUND` — перша активація, ключ прив'язано до цього HWID; `AUTHENTICATED` — той самий пристрій.
- `expires_at`: кінець строку (рахується від першої активації).
- `session_token`: сервер зберігає лише його `sha256`. На ключ одна жива сесія: новий handshake закриває попередні (`replaced`).

Помилки: `400 VALIDATION_ERROR`, `426 LOADER_OUTDATED` (`details: { latest, min_version }`), `404 KEY_NOT_FOUND`, `403 KEY_BANNED`, `403 KEY_EXPIRED`, `403 HWID_MISMATCH`, `429 TOO_MANY_REQUESTS` (30 спроб за 10 хв з адреси), `503 DB_UNAVAILABLE`.

## Сесія

Сесія жива, поки `last_seen_at + session_timeout_sec > now()`; кожен запит з токеном її продовжує (запис у базу не частіше ніж раз на 10 с). Як і прострочений ключ, кінець сесії обчислюється під час запиту, фонової задачі немає.

| Помилка                                    | Коли                                      |
| :----------------------------------------- | :---------------------------------------- |
| `401 UNAUTHENTICATED`                      | заголовка немає або такого токена немає   |
| `401 SESSION_ENDED`, `details: { reason }` | сесію закрито; причина лишається назавжди |

`reason`: `replaced` (новий вхід цим ключем), `timeout`, `logout`, `banned` (адмін заблокував ключ), `expired`, `hwid_reset` (адмін скинув HWID). Модуль `loader` не імпортує `licenses` (ADR 0003): бан і скидання HWID він бачить, бо читає ліцензію разом із сесією на кожному запиті.

## Програма і модель

- `GET /loader/manifest?variant=nvidia&sm=86` (або `variant=generic` без `sm`): `{ release, variant, sm, cuda, files[] }`. У `files` — усе, що має лежати в теці програми: файли варіанту, збирач TensorRT лише під цей `sm`, для Ready Engine — поточні моделі всіх ігор (Engine — жодної). У кожного файлу `path`, `size`, `zsize` (байти в мережі, файл стиснуто zstd), `sha256`, `kind`. Помилки: `503 NO_RELEASE` (нічого не опубліковано), `400 VALIDATION_ERROR` (невідомий `sm`, у `details.supported` — відомі).
- `GET /loader/blobs/:sha256`: файл, стиснутий zstd; `Range: bytes=N-` → `206`, `N` ≥ розміру → `416`. Файл поза поточним випуском і поза поточними моделями (для Engine — будь-яка модель) → `404 NOT_FOUND`.
- `POST /loader/keys` `{ "models": ["RW_4K_576x768_2026-12-05_0831"] }` → `{ "keys": { "<key_id>": "64 hex" } }`. Ключ не зберігається: `HMAC-SHA256(LOADER_MODELS_SECRET, "nzm2:" + key_id)`. Невідома модель або ключ Engine → `404 NOT_FOUND`; знята з роздачі модель відкривається (користувач міг ще не оновитися).

Рішення власника продукту (2026-12-07): готова модель Ready Engine **сама завантажується в лоадері після введення ключа**. Рішення 2026-12-09: лоадер робить усе сам (оновлення себе й програми, модель, сесія); сервер — цей бекенд на VPS; CUDA Toolkit користувач ставить за посиланням з лоадера (`cuda.url` у маніфесті), у збірку його не кладемо.

## Публікація (скрипти власника)

`Authorization: Bearer <LOADER_RELEASE_TOKEN>`; без змінної — `503 LOADER_UNAVAILABLE`.

| Запит                                          | Що робить                                                                                                                                 |
| :--------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------- |
| `HEAD /admin/loader/blobs/:sha256`             | `200` файл є (заголовок `x-zsize`), `404` немає                                                                                           |
| `PUT /admin/loader/blobs/:sha256`              | тіло `application/zstd`; сервер розпаковує, звіряє `sha256`, лише тоді зберігає                                                           |
| `POST /admin/loader/releases`                  | випуск `{ release, cuda, variants: { nvidia: { files, builders }, generic: { files } } }` стає поточним; файли мають бути вже завантажені |
| `POST /admin/loader/releases/:release/current` | відкат на попередній випуск                                                                                                               |
| `POST /admin/loader/models`                    | `{ key_id, game, path, size, zsize, sha256, retire_others = true }`                                                                       |
| `DELETE /admin/loader/models/:key_id`          | модель більше не роздається                                                                                                               |
| `POST /admin/loader/self`                      | `{ version, min_version, size, sha256 }`: новий лоадер                                                                                    |

Файли лежать на диску VPS: `LOADER_BLOB_DIR/<2 знаки>/<sha256>.zst`. Таблиці — [`008_loader_distribution.sql`](../../migrations/008_loader_distribution.sql).
