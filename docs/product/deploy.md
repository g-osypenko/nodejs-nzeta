# Бойовий сервер (VPS)

Увесь продукт на одному VPS: сайт, API, оплата, пошта й лоадер. Рішення власника 2026-12-10.

| Що     | Де                                                                                                       |
| :----- | :------------------------------------------------------------------------------------------------------- |
| VPS    | Hetzner Cloud, проєкт `nzeta`, сервер `nzeta-prod`: CPX22 (2 vCPU, 4 ГБ, 80 ГБ), Гельсінкі, Ubuntu 26.04 |
| Адреса | `46.62.174.66`, вхід лише ключем SSH (`root`, пароль вимкнено)                                           |
| Домен  | `neuzeta.com` і `www` → A-записи на VPS у Cloudflare, **без проксі** (сіра хмарка)                       |

## Як влаштовано

```
інтернет → Caddy :80/:443 (HTTPS, Let's Encrypt) → app :3000 (сайт + /api + лоадер) → Postgres 17
```

- [`deploy/vps/compose.yml`](../../deploy/vps/compose.yml): три контейнери в мережі `172.30.0.0/24`. Назовні відкрито лише Caddy. `TRUST_PROXY` довіряє `X-Forwarded-For` лише з цієї мережі, тож обмеження запитів бачать адресу покупця.
- Образ застосунку збирається на VPS з цього репозиторію (`/srv/nzeta/src`).
- Секрети лежать у `/srv/nzeta/.env` (права `600`), не в git. Копія є на ПК власника.
- Файли лоадера лежать у `/srv/nzeta/blobs` (власник `1000`, користувач `node` в образі), база — у томі `nzeta_pgdata`.
- Файрвол `ufw` пропускає лише 22, 80, 443. Встановлено 2 ГБ swap для збирання образу й ввімкнено автооновлення безпеки.

**Чому без проксі Cloudflare.** Встановлення програми лоадером — це сотні МБ на покупця. Безкоштовний проксі Cloudflare не призначений роздавати такі файли й не пропускає запити понад 100 МБ, а скрипт публікації власника завантажує файли TensorRT більшого розміру. Трафік VPS (20 ТБ на місяць) це покриває. Якщо знадобиться захист від DDoS, сайт можна сховати за проксі, а лоадер перевести на окремий `api.neuzeta.com` без проксі.

## Команди (на VPS)

| Що               | Команда                                                                                                                             |
| :--------------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| оновити до гілки | `/srv/nzeta/src/deploy/vps/update.sh [гілка]`: pull → збірка → міграції (schema, data, indexes) → перезапуск → перевірка `/version` |
| стан, журнали    | `cd /srv/nzeta/src/deploy/vps && ./dc ps`, `./dc logs -f app`                                                                       |
| бекап зараз      | `/srv/nzeta/src/deploy/vps/backup.sh`                                                                                               |

Під час перезапуску сайт недоступний кілька секунд.

## Бекапи

Бекапів Hetzner немає (рішення власника: не платити +20 %). Натомість:

1. Cron на VPS (`/etc/cron.d/nzeta-backup`, щодня о 03:30 UTC) запускає [`backup.sh`](../../deploy/vps/backup.sh): `pg_dump` у `/srv/nzeta/backups/nzeta-YYYYMMDD-HHMM.dump`. Зберігаються останні 14 днів.
2. Завдання Windows `nzeta-pull-backups` на ПК власника щодня забирає нові дампи в `D:\nzeta_backups` ([`pull-backups.ps1`](../../deploy/vps/pull-backups.ps1)). Якщо ПК вимкнено, завдання запуститься після ввімкнення. Журнал — `D:\nzeta_backups\pull.log`.

Файли лоадера не бекапляться: їх знову публікує `tools/nzeta_publish.py` з ПК власника.

**Відновлення на новому VPS:** підготувати сервер, як описано вище, → покласти `.env` → `update.sh` → `./dc exec -T db pg_restore -U nzeta -d nzeta --clean --if-exists < nzeta-….dump` → `./dc restart app` → знову опублікувати програму й моделі → перевести A-записи на нову адресу.

## Налаштування `.env` (без значень)

`NODE_ENV=production` (у compose), `APP_BASE_URL=https://neuzeta.com`, `ADMIN_EMAIL`, `WEBHOOK_SECRET`, `PG_PASSWORD`, `MAILER=brevo` + `BREVO_API_KEY`, `MAIL_FROM`, `MAIL_FROM_NAME`, `MAIL_REPLY_TO`, `PAYMENTS_PROVIDER=paygate` + `PAYGATE_API_DOMAIN`, `PAYGATE_CALLBACK_URL=https://neuzeta.com/api/v1/payments/crypto/callback`, `PAYGATE_CALLBACK_SECRET`, `PAYGATE_WALLET_*`, `PAYGATE_CHECKOUT_DOMAIN`, `LOADER_MODELS_SECRET`, `LOADER_RELEASE_TOKEN`.

Brevo приймає API-запити лише з дозволених IP: адресу VPS треба додати на https://app.brevo.com/security/authorised_ips ([mail.md](mail.md)).

## Стан на 2026-12-10

Сервер запущено 2026-12-10, покупців ще немає. На ньому гілка `product/hero-title` (`d5e338e`), застосовано міграції до `009`.

| Гілка                          | Що                                                                                       | PR                   |
| :----------------------------- | :--------------------------------------------------------------------------------------- | :------------------- |
| `product/loader-v2`            | лоадер v2; один ключ Ready Engine (`RE-`) на всі моделі                                  | #35 → `product/base` |
| `product/vps-deploy`           | цей деплой: compose, `update.sh`, бекапи                                                 | #36 → `product/base` |
| `product/ready-models-cleanup` | міграція 009: колонки `model` видалено, код гри моделі — будь-які 2–8 `A-Z0-9`           | —                    |
| `product/key-letters`          | лист із ключем, виданим адміном на акаунт; посилання на лоадер у листах; `GET /download` | —                    |
| `product/site-download`        | кнопка «Завантажити лоадер» (головна, «Мої ліцензії»); листи лише англійською            | —                    |
| `product/hero-title`           | заголовок головної «Neural Zeta · AI CV tracking engine»                                 | —                    |

Кожна гілка відгалужена від попередньої. Вливати по черзі в `product/base`, потім `product/base` → `main` (образи CI збирає лише з `main`). Поки не влито, сервер оновлюють з останньої гілки ланцюжка.

Опубліковано лоадером: випуск програми `2026.12.10-1345` (nvidia і generic, збирачі TensorRT 75 / 86 / 89 / 120), моделі `OW` (OH 288x384), `RW`, `AL`, лоадер `0.4` (мінімум `0.2`).

Правила викатки й публікації для агента — скіл `prod-deploy` у репозиторії `verse3_oh` (`.claude/skills/prod-deploy`): перевірки до, одна команда `ssh -o BatchMode=yes root@46.62.174.66 /srv/nzeta/src/deploy/vps/update.sh <гілка>`, перевірки після, відкат, заборони.
