# Пошта: листи з кодом входу і після оплати

Сайт надсилає два листи: код входу (з посиланням) і ключ після оплати. Обидва — простий текст, спершу англійською, потім українською. Відправляє [Brevo](https://www.brevo.com) через HTTP API, адреса відправника — на домені `neuzeta.com`.

## Як це в коді

- Транспорт — [`shared/mail.ts`](../../src/shared/mail.ts): один `POST https://api.brevo.com/v3/smtp/email` із заголовком `api-key`. Без SDK. Успіх — `201 {messageId}`, `messageId` пишеться в лог.
- Тексти листів будують модулі: вхід — [`auth.mailer.ts`](../../src/modules/auth/auth.mailer.ts), покупка — [`licenses.mailer.ts`](../../src/modules/licenses/licenses.mailer.ts).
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

Кроки в інтерфейсах Brevo і Cloudflare описані станом на грудень 2026: назви пунктів меню можуть відрізнятися.

### 1. Домен у Brevo

1. Brevo → **Senders, Domains & Dedicated IPs** → **Domains** → **Add a domain** → `neuzeta.com`.
2. Brevo покаже DNS-записи: код підтвердження (`TXT brevo-code:…`), DKIM (ім'я закінчується на `._domainkey`) і DMARC (`_dmarc`). Те саме віддає API: `GET /v3/senders/domains/neuzeta.com` → `dns_records`. Якщо Brevo запропонує налаштувати їх у Cloudflare автоматично, погоджуйся. Інакше вноси вручну: Cloudflare → `neuzeta.com` → **DNS** → **Records** → **Add record**.
3. **Якщо DKIM — це `CNAME`, вимкни для нього проксі Cloudflare** (сіра хмарка, «DNS only»). Із помаранчевою хмаркою DKIM не перевіриться.
4. Якщо Brevo не показав DMARC, додай сам: `TXT`, ім'я `_dmarc`, значення `v=DMARC1; p=none; rua=mailto:<твоя пошта>`. Без DMARC Gmail і Yahoo кладуть масові листи в спам або відхиляють їх.
5. Brevo → **Authenticate** (перевірка). DNS Cloudflare оновлюється за хвилини.

### 2. Відправник

Brevo → **Senders** → **Add a sender**: ім'я `neuzeta`, адреса `no-reply@neuzeta.com`. На автентифікованому домені поштову скриньку для адреси заводити не треба.

### 3. Ключ API

Brevo → **SMTP & API** → **API Keys** → **Generate a new API key**. Ключ показується один раз: одразу у `.env`, нікуди більше.

Brevo може блокувати API-запити з незнайомих IP (**Security** → **Authorized IPs**). Якщо перший лист не пішов і в лозі `mail rejected by Brevo` з `unauthorized`, додай туди IP машини: домашній зараз, IP VPS — коли переїдемо.

### 4. Вхідна пошта: Cloudflare Email Routing

Щоб покупці могли відповісти, а адреса `support@neuzeta.com` працювала без поштового сервера:

1. Cloudflare → `neuzeta.com` → **Email** → **Email Routing** → увімкнути. Cloudflare сам додасть записи `MX` і `SPF`.
2. **Routing rules** → `support@neuzeta.com` → переслати на свою особисту пошту (її треба підтвердити листом).
3. **У домену може бути лише один `SPF`-запис** (`TXT` на `neuzeta.com`, що починається з `v=spf1`). Якщо Brevo теж попросив SPF, об'єднай в один рядок, наприклад `v=spf1 include:_spf.mx.cloudflare.net include:spf.brevo.com ~all`, із тими `include`, які показують обидва сервіси.

### 5. `.env`

```dotenv
MAILER=brevo
BREVO_API_KEY=xkeysib-...
MAIL_FROM=no-reply@neuzeta.com
MAIL_FROM_NAME=neuzeta
MAIL_REPLY_TO=support@neuzeta.com
APP_BASE_URL=https://neuzeta.com
```

Конфіг на старті вимагає `BREVO_API_KEY`, `MAIL_FROM` і `APP_BASE_URL`: без останнього посилання в листі вело б на внутрішню адресу сервера.

**Поки сайт не на `neuzeta.com`**, посилання з листа не відкриється, але код із листа працює. Для перевірки локально: `APP_BASE_URL=http://localhost:5173`, тоді працює і посилання.

### 6. Перевірка

1. `npm run local` із `MAILER=brevo` у `.env`, вхід на своїй пошті: лист має прийти, а в лозі з'явитися `mail accepted by Brevo`.
2. У Gmail: **Show original** → `SPF: PASS`, `DKIM: PASS` (домен `neuzeta.com`), `DMARC: PASS`.
3. Brevo → **Transactional** → **Logs**: лист має статус delivered.
