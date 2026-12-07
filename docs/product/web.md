# Вебкабінет — продуктовий трек

Трек `product/*` (див. [`AGENTS.md`](../../AGENTS.md) §0). Архітектура — [ADR 0008](../adr/0008-frontend-react-same-origin.md).

## Що вже є (каркас, `product/web`)

| Сторінка          | Маршрут                   | API                                                                                                                                                                        |
| :---------------- | :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Тарифи + «Купити» | `/`                       | `GET plans`, `POST orders` (новий `Idempotency-Key` на клік); Engine / Ready Engine, перемикач «місяць / квартал», Lifetime «скоро» ([lifetime-plan.md](lifetime-plan.md)) |
| Вхід за кодом     | `/login`, `/login/verify` | `POST auth/code`, `POST auth/code/verify`, `POST auth/link/verify`, `GET auth/me`                                                                                          |
| Мої ліцензії      | `/licenses`               | `GET licenses`                                                                                                                                                             |
| Стан замовлення   | `/orders/:id`             | `GET orders/:id`                                                                                                                                                           |

Запуск локально: `npm run dev` (API на `:3000`) + `npm run web:dev` → http://localhost:5173. Прод-збірка: `npm run web:build`, потім `WEB_DIST_DIR=web/dist npm start` → http://127.0.0.1:3000.

## Крок перед оплатою

«Купити» в картці тарифу не створює замовлення одразу: спершу в картці відкривається крок, де сказано, що саме купується.

- **Engine:** попередження, що це лише Engine без готових кастомних моделей, свої моделі покупець приносить сам.
- **Ready Engine:** у покупку входить 1 готова кастомна модель і можливість завантажувати власні. Покупець обирає одну з моделей (`OW`, `RW`, `AL`); поки модель не обрано, «Перейти до оплати» неактивна.
- «Перейти до оплати» створює замовлення `POST orders { planId, model }`, «Назад» закриває крок. Для Ready Engine модель обов'язкова, для Engine заборонена (`400 VALIDATION_ERROR`).
- Після оплати ключ починається з коду моделі (`OW-…`, `RW-…`, `AL-…`), а лоадер завантажує цю модель сам ([loader-contract.md](loader-contract.md)). Модель видно на сторінці замовлення й у «Моїх ліцензіях».

Поки що заглушки:

- у плитках моделей лише коди й «скоро»: назв і зображень ще немає ([`web/src/models.ts`](../../web/src/models.ts)). Коди мусять збігатися з `READY_MODELS` у [`license-key.ts`](../../src/shared/license-key.ts) і з `CHECK` міграції 007;
- адмін видає ключ Ready Engine без моделі (`RE-…`): вибору моделі в `POST admin/licenses` немає;
- лист після оплати модель окремо не називає: її видно з префікса ключа.

## Свідомі компроміси каркаса

- ~~Bearer-токен у `localStorage`~~ — з [ADR 0011](../adr/0011-passwordless-email-code-and-cookie-session.md) сесія в httpOnly-cookie, вхід за кодом з пошти. Листи поки пишуться в лог (`MAILER=console`): справжня відправка (Brevo) — коли буде домен.
- Немає тестів компонентів і e2e браузером.
- Немає сторінки адмінки, хоча API для неї є: реєстр `GET admin/licenses?status&email`, пошук користувача `GET admin/users?email` (частина email → `id` і кількість ліцензій, щоб видати ключ через `POST admin/licenses`), бан і скидання HWID — лише адмін.
- Замовлення лишається `PENDING`: справжнього платіжного провайдера немає (spec §7).

## Відкриті рішення (ухвалює власник продукту)

1. ~~**Сесія**~~ — вирішено: httpOnly-cookie + перевірка `Origin` ([ADR 0011](../adr/0011-passwordless-email-code-and-cookie-session.md)). Вхід паролем прибрано зовсім (крок 2 ADR 0011).
2. ~~**CORS**~~ — вирішено: CORS прибрано зовсім, див. [security.md](security.md).
3. **Платіжний провайдер:** LiqPay / WayForPay / Stripe — підписаний вебхук (HMAC) замість спільного секрету.
4. **Тести фронту:** Vitest + Testing Library (компоненти) і Playwright (сценарій покупця) — у CI як окремий required check.
5. **VPS:** Caddy (HTTPS, статика `web/dist`, reverse proxy `/api` → 2 контейнери blue/green) — заміна кроку Render у CD.
