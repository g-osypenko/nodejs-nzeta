import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/shared/config.js';
import { isDbUnavailable, isTransientDbError } from '../../../src/shared/db/errors.js';
import {
  generateLicenseKey,
  isExpired,
  LICENSE_KEY_PATTERN,
} from '../../../src/shared/license-key.js';

describe('license key', () => {
  it.each([
    ['ENGINE', 'EN'],
    ['READY_ENGINE', 'RE'],
  ] as const)(
    'generates %s keys %s-XXXX-XXXX-XXXX, upper-case hex, all different',
    (tier, prefix) => {
      const keys = new Set(Array.from({ length: 200 }, () => generateLicenseKey(tier)));
      expect(keys.size).toBe(200);
      for (const key of keys) {
        expect(key).toMatch(LICENSE_KEY_PATTERN);
        expect(key.startsWith(`${prefix}-`)).toBe(true);
      }
    },
  );

  it.each(['OW', 'RW', 'AL'] as const)(
    'a Ready Engine key bought with the %s model carries its code as the prefix',
    (model) => {
      const key = generateLicenseKey('READY_ENGINE', model);
      expect(key).toMatch(new RegExp(`^${model}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$`));
      expect(key).toMatch(LICENSE_KEY_PATTERN);
    },
  );

  it.each([
    ['APP-0A1B-2C3D-4E5F', true], // legacy keys stay valid
    ['EN-0A1B-2C3D-4E5F', true],
    ['RE-0A1B-2C3D-4E5F', true],
    ['OW-0A1B-2C3D-4E5F', true],
    ['RW-0A1B-2C3D-4E5F', true],
    ['AL-0A1B-2C3D-4E5F', true],
    ['XX-0A1B-2C3D-4E5F', false],
    ['RE0A1B-2C3D-4E5F', false],
    ['app-0a1b-2c3d-4e5f', false],
    ['APP-0A1B-2C3D-4E5', false],
    ['APP-0A1B-2C3D-4E5F0', false],
    ['XAPP-0A1B-2C3D-4E5F', false],
    ['APP-0A1B-2C3D-4E5G', false],
  ])('pattern %s → %s', (key, ok) => {
    expect(LICENSE_KEY_PATTERN.test(key)).toBe(ok);
  });

  it('isExpired: null never expires; boundary expiresAt == now is expired', () => {
    const now = new Date('2030-01-01T00:00:00.000Z');
    expect(isExpired(null, now)).toBe(false);
    expect(isExpired(new Date(now.getTime() - 1), now)).toBe(true);
    expect(isExpired(new Date(now.getTime()), now)).toBe(true);
    expect(isExpired(new Date(now.getTime() + 1), now)).toBe(false);
    expect(isExpired(new Date(Date.now() + 60_000))).toBe(false);
  });
});

describe('config (env validation, fail fast)', () => {
  const base = {
    WEBHOOK_SECRET: 'x'.repeat(16),
    ADMIN_EMAIL: 'Admin@Test.Local',
  };

  it('applies defaults and normalises the admin email', () => {
    const c = loadConfig({ ...base, DATA_SOURCE: 'memory' });
    expect(c).toMatchObject({
      port: 3000,
      host: '127.0.0.1',
      dataSource: 'memory',
      databaseUrl: null,
      dbPoolMax: 10,
      dbStatementTimeoutMs: 5000,
      sessionTtlHours: 24,
      gitCommit: 'dev-local',
      debugHeaders: false,
      adminEmail: 'admin@test.local',
    });
  });

  it('defaults to postgres and then requires DATABASE_URL', () => {
    expect(() => loadConfig(base)).toThrow(/DATABASE_URL: DATABASE_URL is required/);
    expect(loadConfig({ ...base, DATABASE_URL: 'postgres://x' }).databaseUrl).toBe('postgres://x');
  });

  // Added after mutation testing: `min(1)` → `max(1)` on HOST / GIT_COMMIT survived because no test
  // ever passed them explicitly — a schema rejecting every real host would have stayed green.
  it('accepts explicit HOST and GIT_COMMIT values, rejects empty ones', () => {
    const c = loadConfig({
      ...base,
      DATA_SOURCE: 'memory',
      HOST: '0.0.0.0',
      GIT_COMMIT: 'abc1234',
    });
    expect([c.host, c.gitCommit]).toEqual(['0.0.0.0', 'abc1234']);
    expect(() => loadConfig({ ...base, DATA_SOURCE: 'memory', HOST: '' })).toThrow(/HOST/);
    expect(() => loadConfig({ ...base, DATA_SOURCE: 'memory', GIT_COMMIT: '' })).toThrow(
      /GIT_COMMIT/,
    );
  });

  it('reports every invalid variable, separated, with a hint', () => {
    expect(() =>
      loadConfig({ ...base, DATA_SOURCE: 'memory', WEBHOOK_SECRET: 'x', PORT: 'y' }),
    ).toThrow(/PORT: .+; WEBHOOK_SECRET: WEBHOOK_SECRET must be at least 16 chars/);
  });

  it('DEV_LOGIN_CODE: off by default, 6-8 digits, refused when NODE_ENV=production', () => {
    expect(loadConfig({ ...base, DATA_SOURCE: 'memory' }).devLoginCode).toBeNull();
    const dev = loadConfig({ ...base, DATA_SOURCE: 'memory', DEV_LOGIN_CODE: '11111111' });
    expect(dev.devLoginCode).toBe('11111111');
    expect(() =>
      loadConfig({ ...base, DATA_SOURCE: 'memory', DEV_LOGIN_CODE: '1111-1111' }),
    ).toThrow(/DEV_LOGIN_CODE must be 6-8 digits/);
    expect(() =>
      loadConfig({
        ...base,
        DATA_SOURCE: 'memory',
        DEV_LOGIN_CODE: '11111111',
        NODE_ENV: 'production',
      }),
    ).toThrow(/DEV_LOGIN_CODE is not allowed when NODE_ENV=production/);
  });

  it('PAYMENTS_PROVIDER: fake by default, refused in production; none is allowed there', () => {
    const mem = { ...base, DATA_SOURCE: 'memory' };
    expect(loadConfig(mem).payments).toEqual({
      provider: 'fake',
      cardProviderFeeRate: 0.04,
      paygate: null,
    });
    expect(() => loadConfig({ ...mem, NODE_ENV: 'production' })).toThrow(
      /PAYMENTS_PROVIDER=fake shows buyers fake addresses/,
    );
    const none = loadConfig({ ...mem, NODE_ENV: 'production', PAYMENTS_PROVIDER: 'none' });
    expect(none.payments).toEqual({ provider: 'none', cardProviderFeeRate: 0.04, paygate: null });
  });

  it('PAYGATE_WALLET_SOL: a base58 Solana address is a payout wallet on its own; anything else is refused', () => {
    const paygate = {
      ...base,
      DATA_SOURCE: 'memory',
      PAYMENTS_PROVIDER: 'paygate',
      PAYGATE_API_DOMAIN: 'api-myshop-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to',
      PAYGATE_CALLBACK_URL: 'https://shop.example.com/api/v1/payments/crypto/callback',
      PAYGATE_CALLBACK_SECRET: 'a'.repeat(64),
    };
    const sol = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
    expect(loadConfig({ ...paygate, PAYGATE_WALLET_SOL: sol }).payments.paygate?.wallets).toEqual({
      sol,
    });
    // 0 and O are not base58: a mistyped address fails at startup, not at the first payment.
    expect(() => loadConfig({ ...paygate, PAYGATE_WALLET_SOL: 'O'.repeat(44) })).toThrow(
      /PAYGATE_WALLET_SOL/,
    );
  });

  it('PAYGATE_API_DOMAIN: the dedicated endpoint or an own domain, never the shared one', () => {
    const paygate = {
      ...base,
      DATA_SOURCE: 'memory',
      PAYMENTS_PROVIDER: 'paygate',
      PAYGATE_CALLBACK_URL: 'https://shop.example.com/api/v1/payments/crypto/callback',
      PAYGATE_CALLBACK_SECRET: 'a'.repeat(64),
      PAYGATE_WALLET_EVM: `0x${'1'.repeat(40)}`,
    };
    const domain = (value: string): string | undefined =>
      loadConfig({ ...paygate, PAYGATE_API_DOMAIN: value }).payments.paygate?.apiDomain;

    expect(domain('api-myshop-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to')).toBe(
      'api-myshop-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to',
    );
    expect(domain('api-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to')).toBe(
      'api-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to',
    );
    // Pasted with stray spaces or capitals: still the same host.
    expect(domain(' API-MyShop-1A2B3C4D5E6F7A8B9C0D1E2F.paygate.to ')).toBe(
      'api-myshop-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to',
    );
    expect(domain('api.myshop.com')).toBe('api.myshop.com');

    for (const shared of ['api.paygate.to', 'checkout.paygate.to', 'paygate.to']) {
      expect(() => domain(shared)).toThrow(/shared api\.paygate\.to is closed/);
    }
    // Too short a suffix: not an endpoint PayGate issues.
    expect(() => domain('api-myshop-1a2b.paygate.to')).toThrow(/dedicated api-….paygate.to/);
    for (const notHost of [
      'https://api-myshop-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to',
      'api-myshop-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to/',
      'api.myshop.com:8443',
      'localhost',
    ]) {
      expect(() => domain(notHost)).toThrow(/host name only/);
    }
  });

  it('PAYGATE_CHECKOUT_DOMAIN: our own domain; the dedicated endpoint for tests only; card service fee 0–20 %', () => {
    const endpoint = 'api-myshop-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to';
    const paygate = {
      ...base,
      DATA_SOURCE: 'memory',
      PAYMENTS_PROVIDER: 'paygate',
      PAYGATE_API_DOMAIN: endpoint,
      PAYGATE_CALLBACK_URL: 'https://shop.example.com/api/v1/payments/crypto/callback',
      PAYGATE_CALLBACK_SECRET: 'a'.repeat(64),
      PAYGATE_WALLET_EVM: `0x${'1'.repeat(40)}`,
    };
    const load = (patch: Record<string, string>): ReturnType<typeof loadConfig>['payments'] =>
      loadConfig({ ...paygate, ...patch }).payments;

    expect(load({}).paygate?.checkoutDomain).toBeUndefined();
    expect(load({ PAYGATE_CHECKOUT_DOMAIN: ' Pay.MyShop.com ' }).paygate?.checkoutDomain).toBe(
      'pay.myshop.com',
    );
    // No domain yet: the endpoint itself works for a test, never in production.
    expect(load({ PAYGATE_CHECKOUT_DOMAIN: endpoint }).paygate?.checkoutDomain).toBe(endpoint);
    expect(() => load({ PAYGATE_CHECKOUT_DOMAIN: endpoint, NODE_ENV: 'production' })).toThrow(
      /PAYGATE_CHECKOUT_DOMAIN must be your own domain/,
    );
    for (const host of ['checkout.paygate.to', 'api-other-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to']) {
      expect(() => load({ PAYGATE_CHECKOUT_DOMAIN: host })).toThrow(
        /PAYGATE_CHECKOUT_DOMAIN must be your own domain/,
      );
    }
    expect(() => load({ PAYGATE_CHECKOUT_DOMAIN: 'https://pay.myshop.com' })).toThrow(
      /host name only/,
    );

    expect(load({ PAYGATE_CARD_PROVIDER_FEE_PERCENT: '3.5' }).cardProviderFeeRate).toBe(0.035);
    expect(() => load({ PAYGATE_CARD_PROVIDER_FEE_PERCENT: '21' })).toThrow(
      /PAYGATE_CARD_PROVIDER_FEE_PERCENT/,
    );
  });

  it('parses numbers and booleans from strings', () => {
    const c = loadConfig({ ...base, DATA_SOURCE: 'memory', PORT: '8080', DEBUG_HEADERS: 'true' });
    expect(c.port).toBe(8080);
    expect(c.debugHeaders).toBe(true);
  });

  it.each([
    ['short webhook secret', { WEBHOOK_SECRET: 'short' }, /WEBHOOK_SECRET/],
    ['bad admin email', { ADMIN_EMAIL: 'nope' }, /ADMIN_EMAIL/],
    ['non-numeric port', { PORT: 'abc' }, /PORT/],
    ['unknown data source', { DATA_SOURCE: 'mysql' }, /DATA_SOURCE/],
  ])('rejects %s with a readable message', (_case, patch, field) => {
    expect(() => loadConfig({ ...base, DATA_SOURCE: 'memory', ...patch })).toThrow(field);
  });
});

describe('db error classification', () => {
  const err = (code: unknown): unknown => Object.assign(new Error('x'), { code });

  it.each([
    // [code, unavailable → 503, transient → retry]
    ['ECONNREFUSED', true, true],
    ['ECONNRESET', true, true],
    ['CONNECT_TIMEOUT', true, true],
    ['CONNECTION_CLOSED', true, true],
    ['CONNECTION_ENDED', true, true],
    ['CONNECTION_DESTROYED', true, true],
    ['ETIMEDOUT', true, true],
    ['EPIPE', true, true],
    ['ENOTFOUND', true, true],
    ['EAI_AGAIN', true, true],
    ['08006', true, true], // connection_failure (class 08)
    ['57P01', true, true], // admin_shutdown
    ['57P02', true, true], // crash_shutdown
    ['57P03', true, true], // cannot_connect_now
    ['53300', true, true], // too_many_connections
    ['57014', true, false], // statement timeout: 503, but NOT retried
    ['40001', false, true], // serialization_failure
    ['40P01', false, true], // deadlock_detected
    ['23505', false, false], // unique_violation: a bug/conflict, never retried
    ['23503', false, false],
  ])('%s → unavailable=%s transient=%s', (code, unavailable, transient) => {
    expect(isDbUnavailable(err(code))).toBe(unavailable);
    expect(isTransientDbError(err(code))).toBe(transient);
  });

  it.each([
    ['no code', new Error('x')],
    ['numeric code', err(42)],
    ['null', null],
    ['string', 'ECONNREFUSED'],
  ])('non-db values (%s) are neither unavailable nor transient', (_case, value) => {
    expect(isDbUnavailable(value)).toBe(false);
    expect(isTransientDbError(value)).toBe(false);
  });
});
