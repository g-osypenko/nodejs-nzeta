# Пошта: листи з кодом входу, після оплати і з виданим ключем

Сайт надсилає три листи: код входу (з посиланням), ключ після оплати і ключ, який адмін видав на акаунт (з 2026-12-10). Листи з ключем містять посилання на лоадер `https://neuzeta.com/download` (переадресація на поточну збірку `GET /api/v1/loader/self`) і два кроки: завантажити, ввести ключ. Усі — простий текст **лише англійською** (рішення власника 2026-12-10: Gmail сам перекладає лист читачу). Відправляє [Brevo](https://www.brevo.com) через HTTP API, адреса відправника — на домені `neuzeta.com`.

## Як це в коді

- Транспорт — [`shared/mail.ts`](../../src/shared/mail.ts): один `POST https://api.brevo.com/v3/smtp/email` із заголовком `api-key`. Без SDK. Успіх — `201 {messageId}`, `messageId` пишеться в лог.
- Тексти листів будують модулі: вхід — [`auth.mailer.ts`](../../src/modules/auth/auth.mailer.ts), покупка й виданий ключ — [`licenses.mailer.ts`](../../src/modules/licenses/licenses.mailer.ts). Лист, що не відправився, лише пишеться в лог: ключ уже є на сторінці «Мої ліцензії».
- Режими `MAILER`: `brevo` — справжня відправка; `console` — лист у лог (`npm run local` показує код у терміналі); `memory` — тести.
- У лог ніколи не потрапляє текст листа (у ньому код) і ключ API; при помилці — лише статус і код помилки Brevo.

### Якщо Brevo не прийняв лист

| Лист         | Що бачить покупець                                                                         |
| :----------- | :----------------------------------------------------------------------------------------- |
| Код входу    | `503 MAIL_UNAVAILABLE`, `Retry-After: 60`, на сайті «Не вдалося надіслати лист…»           |
| Після оплати | нічого: оплата зарахована, помилка лише в лозі, ключ є на сторінці «Мої ліцензії» на сайті |

Свідомо не зроблено:

- **Черга повторної відправки.** Лист з кодом покупець просто запитує ще раз. Лист після оплати не повторюється: ключ однаково на сайті.
- **Невдала спроба теж рахується в ліміт** «один код на хвилину, п'ять на годину»: код створюється до відправки. Якщо Brevo впав, сайт не засипає його повторами.
- **HTML-версія листа.** Brevo приймає один тип тіла на запит, простий текст рідше потрапляє в спам і читається скрізь.

## Налаштування (один раз)

Зроблено 2026-12-08 через API Brevo і Cloudflare: так швидше й надійніше, ніж шукати кнопки. Потрібні два ключі, обидва лише в `.env`:

- `BREVO_API_KEY` — Brevo → **SMTP & API** → **API Keys** → **Generate a new API key** (https://app.brevo.com/settings/keys/api). Ним же сайт надсилає листи.
- `CLOUDFLARE_API_TOKEN` — https://dash.cloudflare.com/profile/api-tokens: політика **Zone** на `neuzeta.com` з **DNS Write**, **Zone Read**, **Email Routing Rules Edit**; політика **Account** з **Email Routing Addresses Edit**. Потрібен лише для налаштування, сайт його не читає.

Brevo блокує API-запити з незнайомих IP: додай IP машини на https://app.brevo.com/security/authorised_ips (у відповіді API буде `unauthorized` і `unrecognised IP address …`). Домашній IP може змінитися; IP VPS — додати при переїзді.

### 1. Домен у Brevo

1. `POST /v3/senders/domains {"name":"neuzeta.com"}` → у відповіді `dns_records`. Brevo попросив чотири записи (SPF не просить):

   | Тип     | Ім'я                | Значення                                           |
   | :------ | :------------------ | :------------------------------------------------- |
   | `CNAME` | `brevo1._domainkey` | `b1.neuzeta-com.dkim.brevo.com` (DKIM)             |
   | `CNAME` | `brevo2._domainkey` | `b2.neuzeta-com.dkim.brevo.com` (DKIM)             |
   | `TXT`   | `@`                 | `brevo-code:…` (підтвердження домену)              |
   | `TXT`   | `_dmarc`            | `v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com` |

2. Записи внесено в Cloudflare (`POST /zones/{zone}/dns_records`). **`CNAME` DKIM — без проксі** (`proxied: false`, сіра хмарка): із проксі DKIM не перевіриться.
3. `PUT /v3/senders/domains/neuzeta.com/authenticate` → «Domain has been authenticated successfully», усі чотири записи `status: true`.

Без DMARC Gmail і Yahoo кладуть такі листи в спам або відхиляють; звіти DMARC (`rua`) приходять у Brevo.

### 2. Відправник

`POST /v3/senders {"name":"nzeta","email":"no-reply@neuzeta.com"}` → активний одразу: домен автентифікований, поштова скринька для цієї адреси не потрібна.

### 3. Вхідна пошта: Cloudflare Email Routing

Головна підтримка — Discord (посилання в кожному листі). Пошта — запасний шлях: відповідь на наш лист (`MAIL_REPLY_TO=support@neuzeta.com`) або лист на `support@neuzeta.com` пересилається на особистий Gmail власника. Поштового сервера немає.

Зроблено 2026-12-08 через API:

1. Адреса пересилання: `POST /accounts/{account}/email/routing/addresses` (пошта акаунта Cloudflare підтверджується одразу, інша — листом із посиланням).
2. Увімкнення: `POST /zones/{zone}/email/routing/dns`. Cloudflare сам додав три `MX` (`route1..3.mx.cloudflare.net`), `SPF` `v=spf1 include:_spf.mx.cloudflare.net ~all` і свій DKIM `cf2024-1._domainkey`.
3. Правило: `POST /zones/{zone}/email/routing/rules` — `to = support@neuzeta.com` → forward. Інші адреси домену (зокрема `no-reply@`) нікуди не ведуть.

**У домену може бути лише один `SPF`-запис** (`TXT` на `neuzeta.com`, що починається з `v=spf1`). Brevo його не потребує: SPF перевіряється на його власному домені повернень, а DMARC проходить за DKIM `neuzeta.com`. Новий сервіс, якому потрібен SPF, дописує свій `include` у той самий рядок.

### 4. `.env`

```dotenv
MAILER=brevo
BREVO_API_KEY=xkeysib-...
MAIL_FROM=no-reply@neuzeta.com
MAIL_FROM_NAME=nzeta
MAIL_REPLY_TO=support@neuzeta.com
APP_BASE_URL=https://neuzeta.com
```

Конфіг на старті вимагає `BREVO_API_KEY`, `MAIL_FROM` і `APP_BASE_URL`: без останнього посилання в листі вело б на внутрішню адресу сервера.

Локально: `npm run local -- --mail` — справжні листи через Brevo (у `.env` потрібні `BREVO_API_KEY` і `MAIL_FROM`; `APP_BASE_URL=http://localhost:5173` ставить сам скрипт) і випадкові коди замість тестового 1111-1111.

### 5. Перевірка

1. `npm run local -- --mail`, вхід на своїй пошті: лист має прийти, а в лозі з'явитися `mail accepted by Brevo`.
2. У Gmail: **Show original** → `SPF: PASS`, `DKIM: PASS` (домен `neuzeta.com`), `DMARC: PASS`.
3. Brevo → **Transactional** → **Logs**: лист має статус delivered.
4. Лист на `support@neuzeta.com` приходить у Gmail власника.

Перевірено 2026-12-08: лист з кодом прийшов за секунду, SPF / DKIM (`neuzeta.com`, селектор `brevo1`) / DMARC — PASS, вхід за кодом пройшов.
