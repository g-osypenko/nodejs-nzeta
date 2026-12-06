# Оплата криптою (USDT) через PayGate.to

Як влаштовано в коді і як увімкнути. Пояснення для власника продукту — [crypto-primer.md](crypto-primer.md).

## Як платить покупець

1. На сторінці замовлення обирає мережу USDT: TRON, BNB Chain, Polygon або TON (лише ті, для яких налаштовано гаманець).
2. `POST /api/v1/orders/:id/crypto { method }` створює рахунок: адреса депозиту від PayGate і точна сума. Та сама мережа віддає той самий рахунок; інша мережа — новий.
3. Покупець надсилає USDT. PayGate пересилає гроші на наш гаманець і шле callback `GET /api/v1/payments/crypto/callback`.
4. Бек зараховує транзакцію. Коли надходження за рахунком сягають 98 % суми, замовлення стає `PAID` і видається ключ. Сторінка замовлення опитує стан кожні 10 с.

**Сума рахунку** = ціна / (1 − 1 %) + оцінка мережевої комісії PayGate (`fees.php`), округлено вгору до цента. Комісію платить покупець.

## Що перевіряється в callback

| Перевірка                                                                 | Від чого захищає                                          |
| :------------------------------------------------------------------------ | :-------------------------------------------------------- |
| RSA-підпис PayGate (ключ `v1`) над «адреса callback + сирий рядок запиту» | підроблений запит                                         |
| HMAC-токен рахунку в URL callback (`PAYGATE_CALLBACK_SECRET`)             | чужий гаманець PayGate з callback на наше замовлення      |
| ≥ 90 % пересланого пішло на **наш** гаманець (`address_out`)              | витік URL callback: чужий гаманець з нашим callback       |
| мережа й адреса збігаються з рахунком                                     | переказ на інший рахунок                                  |
| одна транзакція (`txid_in`) зараховується один раз                        | повтори callback (PayGate повторює, доки не отримає `ok`) |
| `pending=1` не зараховується                                              | непідтверджена транзакція                                 |

Гроші, що прийшли на вже закрите замовлення, записуються з результатом `LATE` і попередженням у лозі: повернути вручну.

## Код

- Порт: [`licenses.payments.ts`](../../src/modules/licenses/licenses.payments.ts); адаптери [`licenses.payments.paygate.ts`](../../src/modules/licenses/licenses.payments.paygate.ts) і [`licenses.payments.fake.ts`](../../src/modules/licenses/licenses.payments.fake.ts). Вибір — у [`container.ts`](../../src/container.ts) за `PAYMENTS_PROVIDER`.
- Таблиці: `crypto_invoices`, `crypto_receipts` ([`004_crypto_invoices.sql`](../../migrations/004_crypto_invoices.sql)).
- Адаптер написано за офіційним Node SDK PayGate (2.0.0) без додавання його як залежності: два GET-запити й одна перевірка RSA.

## Локально

`PAYMENTS_PROVIDER=fake` (за замовчуванням): адреси `FAKE-…`. Сторінка замовлення показує команду, яка імітує переказ:

```bash
npm run dev:pay-crypto -- <invoiceId> <method> <amount>
```

## Увімкнути PayGate

1. Отримати свій API-ендпоінт на paygate.to (`api-….paygate.to`).
2. Завести гаманці (див. primer) і вписати `PAYGATE_WALLET_*`.
3. `PAYGATE_CALLBACK_URL` має бути доступний з інтернету: для тестів — Cloudflare Tunnel до `localhost:3000`.
4. `PAYGATE_CALLBACK_SECRET`: 64 випадкові hex-символи.
5. `PAYMENTS_PROVIDER=paygate`, перезапуск. Тестовий платіж на мінімальну суму в Polygon або TON.

## Свідомо не зроблено

- Оплата карткою (PayGate card → USDC Polygon): окремий крок.
- Перевірка статусу через `payment-status.php`: SDK радить оновлювати замовлення за підписаним callback, а цей ендпоінт має ліміт запитів.
- QR-код адреси.
- Автоматичне повернення переплат і грошей на закрите замовлення.
