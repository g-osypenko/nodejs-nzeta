# Контракт для лоадера

Що потрібно лоадеру (окремий репозиторій) від бекенду. Джерело правди — код: [`loader.routes.ts`](../../src/modules/loader/loader.routes.ts), [`license-key.ts`](../../src/shared/license-key.ts).

## Формат ключа

`<PP>-XXXX-XXXX-XXXX`, де `X` — великі hex-символи, а `PP` — продукт:

| Префікс | Продукт      | `tier`         |
| :------ | :----------- | :------------- |
| `EN`    | Engine       | `ENGINE`       |
| `RE`    | Ready Engine | `READY_ENGINE` |
| `APP`   | старі ключі  | `ENGINE`       |

Префікс зручний для людей. Що дозволено, лоадер вирішує **за полем `tier` з відповіді сервера**, а не за префіксом.

## Handshake

`POST /api/v1/loader/handshake`, тіло `{ "license_key": "RE-1A2B-3C4D-5E6F", "hwid": "..." }` (`hwid`: 8–128 символів `A-Z a-z 0-9 : _ -`).

Відповідь `200`:

```json
{
  "status": "OK",
  "action": "BOUND",
  "tier": "READY_ENGINE",
  "expires_at": "2027-01-06T10:00:00.000Z"
}
```

- `action`: `BOUND` — перша активація, ключ прив'язано до цього HWID; `AUTHENTICATED` — той самий пристрій.
- `expires_at`: кінець строку (рахується від першої активації).

Помилки (формат `{ error: { code, message }, requestId, processId }`): `400 VALIDATION_ERROR`, `404 KEY_NOT_FOUND`, `403 KEY_BANNED`, `403 KEY_EXPIRED`, `403 HWID_MISMATCH`, `503 DB_UNAVAILABLE`.
