import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_ADMIN, TEST_WEBHOOK_SECRET, type TestApp } from './app.js';
import { signFakeCallback } from '../../src/modules/licenses/licenses.payments.fake.js';

type Json = Record<string, unknown>;
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'OPTIONS';

const PAYLOAD = {
  sensitivity: 0.7,
  resolution: { width: 1920, height: 1080 },
  smoothing: { algorithm: 'ema', strength: 0.3 },
};

/**
 * The HTTP contract of spec.md §1/§3, run against BOTH data sources (spec §4.1):
 * test/unit/api.memory.test.ts and test/integration/api.postgres.test.ts.
 */
export function describeApiContract(label: string, start: () => Promise<TestApp>): void {
  describe(`HTTP API contract — ${label}`, () => {
    let t: TestApp;
    let token = '';
    let adminToken = '';
    let userId = '';
    const email = `contract-${randomUUID()}@test.local`;

    // Every request comes from its own client address unless a test pins one: the scenarios stand
    // for many different visitors, and the per-address limits have a test of their own.
    let clients = 0;
    const nextClient = (): string => {
      clients += 1;
      return `10.${(clients >> 16) & 255}.${(clients >> 8) & 255}.${clients & 255}`;
    };
    const call = (
      method: Method,
      url: string,
      opts: { token?: string; body?: unknown; headers?: Record<string, string>; ip?: string } = {},
    ): Promise<LightMyRequestResponse> =>
      t.app.inject({
        method,
        url,
        remoteAddress: opts.ip ?? nextClient(),
        headers: {
          // `token` = the session cookie, sent like a same-origin browser fetch (CSRF guard).
          ...(opts.token
            ? { cookie: `lch_session=${opts.token}`, 'sec-fetch-site': 'same-origin' }
            : {}),
          ...opts.headers,
        },
        ...(opts.body === undefined ? {} : { payload: opts.body as Json }),
      });
    const body = (res: LightMyRequestResponse): Json => res.json<Json>();
    const code = (res: LightMyRequestResponse): unknown =>
      (body(res)['error'] as Json | undefined)?.['code'];
    const handshake = (key: string, hwid: string): Promise<LightMyRequestResponse> =>
      call('POST', '/api/v1/loader/handshake', { body: { license_key: key, hwid } });

    /** Passwordless sign-in (ADR 0011): the code comes from the in-memory outbox. */
    async function signInToken(to: string): Promise<string> {
      await call('POST', '/api/v1/auth/code', { body: { email: to } });
      // The server stores emails lower-case, so the letter goes to the lower-case address.
      const letter = (t.container.outbox ?? []).filter((m) => m.to === to.toLowerCase()).at(-1);
      if (!letter) throw new Error(`no sign-in letter to ${to}`);
      const res = await call('POST', '/api/v1/auth/code/verify', {
        body: { email: to, code: letter.code },
      });
      const set = res.cookies.find((c) => c.name === 'lch_session');
      if (!set) throw new Error(`no session cookie: ${res.statusCode} ${res.body}`);
      return set.value;
    }

    async function buyLicense(
      planId = 'engine-monthly',
      model?: string,
    ): Promise<{ orderId: string; key: string }> {
      const res = await call('POST', '/api/v1/orders', {
        token,
        body: model === undefined ? { planId } : { planId, model },
        headers: { 'idempotency-key': randomUUID() },
      });
      const orderId = String(body(res)['id']);
      await call('POST', '/api/v1/payments/webhook', {
        body: { eventId: `evt_${randomUUID()}`, orderId, result: 'SUCCEEDED' },
        headers: { 'x-webhook-secret': TEST_WEBHOOK_SECRET },
      });
      const order = await call('GET', `/api/v1/orders/${orderId}`, { token });
      return { orderId, key: String(body(order)['licenseKey']) };
    }

    beforeAll(async () => {
      t = await start();
      token = await signInToken(email);
      userId = String(body(await call('GET', '/api/v1/auth/me', { token }))['id']);
      adminToken = await signInToken(TEST_ADMIN.email);
    });
    afterAll(async () => {
      await t.close();
    });

    describe('system', () => {
      it('GET /version and /health answer 200', async () => {
        expect((await call('GET', '/version')).json()).toMatchObject({ status: 'OK' });
        expect((await call('GET', '/health')).statusCode).toBe(200);
      });

      it('unknown route → 404 ROUTE_NOT_FOUND with correlation ids in body and headers', async () => {
        const res = await call('GET', '/api/v1/nope');
        expect(res.statusCode).toBe(404);
        expect(code(res)).toBe('ROUTE_NOT_FOUND');
        expect(body(res)['requestId']).toBe(res.headers['x-request-id']);
      });

      it('a valid X-Process-Id is adopted; garbage is replaced by a fresh one', async () => {
        const pid = randomUUID();
        const own = await call('GET', '/version', { headers: { 'x-process-id': pid } });
        expect(own.headers['x-process-id']).toBe(pid);
        const bad = await call('GET', '/version', { headers: { 'x-process-id': 'not-a-uuid' } });
        expect(bad.headers['x-process-id']).not.toBe('not-a-uuid');
      });
    });

    describe('auth', () => {
      // One code a minute per address (ADR 0011), so every test signs in with its own email.
      it('email is case-insensitive (stored lower-case); no password hash in the DTO', async () => {
        const e = `case-${randomUUID()}@test.local`;
        const me = body(
          await call('GET', '/api/v1/auth/me', { token: await signInToken(e.toUpperCase()) }),
        );
        expect(me['email']).toBe(e);
        expect(me).not.toHaveProperty('passwordHash');
      });

      it('the password endpoints are gone (ADR 0011)', async () => {
        for (const url of ['/api/v1/auth/register', '/api/v1/auth/login']) {
          const res = await call('POST', url, { body: { email, password: 'whatever-1' } });
          expect(code(res)).toBe('ROUTE_NOT_FOUND');
        }
      });

      it('me with token → 200; without / with a bogus token → 401', async () => {
        expect(body(await call('GET', '/api/v1/auth/me', { token }))['id']).toBe(userId);
        expect(code(await call('GET', '/api/v1/auth/me'))).toBe('UNAUTHENTICATED');
        expect(code(await call('GET', '/api/v1/auth/me', { token: 'bogus' }))).toBe(
          'UNAUTHENTICATED',
        );
        // A Bearer header is not a session any more: only the cookie is (ADR 0011).
        const bearer = await call('GET', '/api/v1/auth/me', {
          headers: { authorization: `Bearer ${token}` },
        });
        expect(code(bearer)).toBe('UNAUTHENTICATED');
      });

      it('logout kills only that session', async () => {
        const other = await signInToken(`other-${randomUUID()}@test.local`);
        expect((await call('POST', '/api/v1/auth/logout', { token: other })).statusCode).toBe(204);
        expect(code(await call('GET', '/api/v1/auth/me', { token: other }))).toBe(
          'UNAUTHENTICATED',
        );
        expect((await call('GET', '/api/v1/auth/me', { token })).statusCode).toBe(200);
      });
    });

    describe('passwordless sign-in and cookie session (ADR 0011)', () => {
      const SAME_ORIGIN = { 'sec-fetch-site': 'same-origin' };

      const letterTo = (to: string): { code: string; link: string } => {
        const letter = (t.container.outbox ?? []).filter((m) => m.to === to).at(-1);
        if (!letter) throw new Error(`no sign-in letter to ${to}`);
        return letter;
      };
      const sessionCookie = (res: LightMyRequestResponse): string => {
        const set = res.cookies.find((c) => c.name === 'lch_session');
        if (!set) throw new Error(`no session cookie: ${res.statusCode} ${res.body}`);
        return `lch_session=${set.value}`;
      };
      const signIn = async (to: string): Promise<string> => `lch_session=${await signInToken(to)}`;

      it('code: 202 → letter with a 6-digit code and a link; verify sets an httpOnly cookie', async () => {
        const e = `otp-${randomUUID()}@test.local`;
        const sent = await call('POST', '/api/v1/auth/code', { body: { email: e.toUpperCase() } });
        expect(sent.statusCode).toBe(202);
        expect(body(sent)).toHaveProperty('expiresAt');
        const letter = letterTo(e);
        expect(letter.code).toMatch(/^\d{6}$/);
        expect(letter.link).toMatch(/\/login\/verify#token=[\w-]{43}$/);

        const wrong = String((Number(letter.code) + 1) % 1_000_000).padStart(6, '0');
        const bad = await call('POST', '/api/v1/auth/code/verify', {
          body: { email: e, code: wrong },
        });
        expect(bad.statusCode).toBe(401);
        expect(code(bad)).toBe('INVALID_CODE');

        const ok = await call('POST', '/api/v1/auth/code/verify', {
          body: { email: e, code: letter.code },
        });
        expect(ok.statusCode).toBe(200);
        expect(body(ok)['user']).toMatchObject({ email: e, role: 'USER' });
        expect(body(ok)).not.toHaveProperty('token');
        const set = ok.cookies.find((c) => c.name === 'lch_session');
        expect(set).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });

        const me = await call('GET', '/api/v1/auth/me', { headers: { cookie: sessionCookie(ok) } });
        expect(body(me)['email']).toBe(e);
        // A used code does not work twice.
        const reused = await call('POST', '/api/v1/auth/code/verify', {
          body: { email: e, code: letter.code },
        });
        expect(code(reused)).toBe('INVALID_CODE');
      });

      it('link: the token of the letter signs in once', async () => {
        const e = `link-${randomUUID()}@test.local`;
        await call('POST', '/api/v1/auth/code', { body: { email: e } });
        const linkToken = decodeURIComponent(letterTo(e).link.split('#token=')[1] ?? '');
        const ok = await call('POST', '/api/v1/auth/link/verify', { body: { token: linkToken } });
        expect(ok.statusCode).toBe(200);
        expect(body(ok)['user']).toMatchObject({ email: e });
        const again = await call('POST', '/api/v1/auth/link/verify', {
          body: { token: linkToken },
        });
        expect(code(again)).toBe('INVALID_CODE');
      });

      it('spaces and dashes in the typed code are ignored ("123-456")', async () => {
        const e = `dash-${randomUUID()}@test.local`;
        await call('POST', '/api/v1/auth/code', { body: { email: e } });
        const { code: c } = letterTo(e);
        const res = await call('POST', '/api/v1/auth/code/verify', {
          body: { email: e, code: ` ${c.slice(0, 3)}-${c.slice(3)} ` },
        });
        expect(res.statusCode).toBe(200);
      });

      it('resend within the cooldown → 429 TOO_MANY_REQUESTS with Retry-After', async () => {
        const e = `cool-${randomUUID()}@test.local`;
        await call('POST', '/api/v1/auth/code', { body: { email: e } });
        const res = await call('POST', '/api/v1/auth/code', { body: { email: e } });
        expect(res.statusCode).toBe(429);
        expect(code(res)).toBe('TOO_MANY_REQUESTS');
        expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      });

      it('one address asking codes for many emails: the 11th in 10 minutes → 429 with Retry-After', async () => {
        const ip = '192.0.2.10';
        for (let i = 0; i < 10; i += 1) {
          const res = await call('POST', '/api/v1/auth/code', {
            ip,
            body: { email: `spray-${i}-${randomUUID()}@test.local` },
          });
          expect(res.statusCode).toBe(202);
        }
        const res = await call('POST', '/api/v1/auth/code', {
          ip,
          body: { email: `spray-x-${randomUUID()}@test.local` },
        });
        expect(res.statusCode).toBe(429);
        expect(code(res)).toBe('TOO_MANY_REQUESTS');
        expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
        // another address is not affected
        const other = await call('POST', '/api/v1/auth/code', {
          ip: '192.0.2.11',
          body: { email: `spray-y-${randomUUID()}@test.local` },
        });
        expect(other.statusCode).toBe(202);
      });

      it('every response carries the security headers; no CORS for foreign origins', async () => {
        const res = await call('GET', '/api/v1/plans', {
          headers: { origin: 'https://evil.example' },
        });
        expect(res.headers['content-security-policy']).toContain("default-src 'self'");
        expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.headers['x-frame-options']).toBe('DENY');
        expect(res.headers['referrer-policy']).toBe('same-origin');
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
        const preflight = await call('OPTIONS', '/api/v1/orders', {
          headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
        });
        expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
      });

      it('bad input → 400: code not 6 digits, bad email, short link token', async () => {
        const e = `bad-${randomUUID()}@test.local`;
        const cases: [string, Json][] = [
          ['/api/v1/auth/code/verify', { email: e, code: '12345' }],
          ['/api/v1/auth/code', { email: 'not-an-email' }],
          ['/api/v1/auth/link/verify', { token: 'short' }],
        ];
        for (const [url, payload] of cases) {
          expect(code(await call('POST', url, { body: payload }))).toBe('VALIDATION_ERROR');
        }
      });

      it('ADMIN_EMAIL signs in by code as the existing ADMIN', async () => {
        // adminToken came from a code sign-in of ADMIN_EMAIL in beforeAll.
        const me = await call('GET', '/api/v1/auth/me', { token: adminToken });
        expect(body(me)).toMatchObject({ email: TEST_ADMIN.email, role: 'ADMIN' });
      });

      it('CSRF: a cookie mutation must prove same origin; a foreign Origin is always rejected', async () => {
        const cookie = await signIn(`csrf-${randomUUID()}@test.local`);
        const order = (headers: Record<string, string>): Promise<LightMyRequestResponse> =>
          call('POST', '/api/v1/orders', {
            body: { planId: 'engine-monthly' },
            headers: { cookie, 'idempotency-key': randomUUID(), ...headers },
          });

        const noProof = await order({});
        expect(noProof.statusCode).toBe(403);
        expect(code(noProof)).toBe('FORBIDDEN');
        expect(code(await order({ origin: 'https://evil.example' }))).toBe('FORBIDDEN');
        expect(code(await order({ 'sec-fetch-site': 'cross-site' }))).toBe('FORBIDDEN');
        expect(code(await order({ origin: 'null' }))).toBe('FORBIDDEN');
        // inject() sends Host: localhost:80 — an Origin with that host is the page's own origin.
        expect((await order({ origin: 'http://localhost:80' })).statusCode).toBe(201);
        expect((await order(SAME_ORIGIN)).statusCode).toBe(201);
        // Reads need no proof.
        const read = await call('GET', '/api/v1/licenses', { headers: { cookie } });
        expect(read.statusCode).toBe(200);
        // Service calls without a session and without an Origin (payment webhook) are not affected,
        // but a foreign Origin is rejected even there.
        const webhook = (headers: Record<string, string>): Promise<LightMyRequestResponse> =>
          call('POST', '/api/v1/payments/webhook', {
            body: { eventId: `evt_${randomUUID()}`, orderId: randomUUID(), result: 'SUCCEEDED' },
            headers: { 'x-webhook-secret': TEST_WEBHOOK_SECRET, ...headers },
          });
        expect(code(await webhook({}))).not.toBe('FORBIDDEN');
        expect(code(await webhook({ origin: 'https://evil.example' }))).toBe('FORBIDDEN');
      });

      it('logout by cookie ends the session and clears the cookie', async () => {
        const cookie = await signIn(`out-${randomUUID()}@test.local`);
        const out = await call('POST', '/api/v1/auth/logout', {
          headers: { cookie, ...SAME_ORIGIN },
        });
        expect(out.statusCode).toBe(204);
        expect(out.cookies.find((c) => c.name === 'lch_session')?.value).toBe('');
        const me = await call('GET', '/api/v1/auth/me', { headers: { cookie } });
        expect(code(me)).toBe('UNAUTHENTICATED');
      });
    });

    describe('plans: two products, lifetime announced', () => {
      it('GET /plans: Engine and Ready Engine on sale, lifetime coming soon without a price', async () => {
        const plans = (await call('GET', '/api/v1/plans')).json<Json[]>();
        expect(plans.map((p) => [p['id'], p['tier'], p['durationDays'], p['priceCents']])).toEqual([
          ['engine-monthly', 'ENGINE', 30, 1100],
          ['engine-quarterly', 'ENGINE', 90, 3000],
          ['ready-monthly', 'READY_ENGINE', 30, 1600],
          ['ready-quarterly', 'READY_ENGINE', 90, 4300],
          ['lifetime', 'READY_ENGINE', null, null],
        ]);
        expect(plans.at(-1)).toMatchObject({ kind: 'LIFETIME', status: 'COMING_SOON' });
      });

      it('ordering lifetime or a retired plan → 409 PLAN_NOT_AVAILABLE', async () => {
        for (const planId of ['lifetime', 'monthly']) {
          const res = await call('POST', '/api/v1/orders', {
            token,
            body: { planId },
            headers: { 'idempotency-key': randomUUID() },
          });
          expect([res.statusCode, code(res)]).toEqual([409, 'PLAN_NOT_AVAILABLE']);
        }
      });

      it('a Ready Engine purchase with a model: the key carries its code; handshake and my licenses report it', async () => {
        const { orderId, key } = await buyLicense('ready-monthly', 'AL');
        expect(key).toMatch(/^AL-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
        const hs = body(await handshake(key, `HWID-TIER-${randomUUID().slice(0, 8)}`));
        expect(hs).toMatchObject({ action: 'BOUND', tier: 'READY_ENGINE', model: 'AL' });
        const mine = (await call('GET', '/api/v1/licenses', { token })).json<Json[]>();
        expect(mine.find((l) => l['key'] === key)).toMatchObject({
          tier: 'READY_ENGINE',
          model: 'AL',
        });
        expect(body(await call('GET', `/api/v1/orders/${orderId}`, { token }))['model']).toBe('AL');
      });

      it('a model is required for Ready Engine, refused for Engine, and must be a known one', async () => {
        // Another buyer: orders are rate-limited per buyer and this suite's buyer orders a lot.
        const buyer = await signInToken(`model-${randomUUID().slice(0, 8)}@example.com`);
        const order = async (b: Json): Promise<unknown> =>
          code(
            await call('POST', '/api/v1/orders', {
              token: buyer,
              body: b,
              headers: { 'idempotency-key': randomUUID() },
            }),
          );
        expect(await order({ planId: 'ready-monthly' })).toBe('VALIDATION_ERROR');
        expect(await order({ planId: 'engine-monthly', model: 'OW' })).toBe('VALIDATION_ERROR');
        expect(await order({ planId: 'ready-monthly', model: 'XX' })).toBe('VALIDATION_ERROR');
      });
    });

    describe('checkout (spec §4.5)', () => {
      it('order needs Idempotency-Key; replay returns the same order; other plan → 409', async () => {
        expect(
          code(await call('POST', '/api/v1/orders', { token, body: { planId: 'engine-monthly' } })),
        ).toBe('VALIDATION_ERROR');
        const headers = { 'idempotency-key': randomUUID() };
        const first = await call('POST', '/api/v1/orders', {
          token,
          body: { planId: 'engine-monthly' },
          headers,
        });
        const replay = await call('POST', '/api/v1/orders', {
          token,
          body: { planId: 'engine-monthly' },
          headers,
        });
        expect([first.statusCode, replay.statusCode]).toEqual([201, 200]);
        expect(body(replay)['id']).toBe(body(first)['id']);
        expect(replay.headers['x-process-id']).toBe(body(first)['processId']);
        const other = await call('POST', '/api/v1/orders', {
          token,
          body: { planId: 'ready-quarterly', model: 'RW' },
          headers,
        });
        expect(code(other)).toBe('IDEMPOTENCY_CONFLICT');
      });

      it('webhook: PAID once, DUPLICATE on replay, ORDER_NOT_PAYABLE for a new event; one license', async () => {
        const headers = { 'idempotency-key': randomUUID() };
        const created = await call('POST', '/api/v1/orders', {
          token,
          body: { planId: 'engine-quarterly' },
          headers,
        });
        const orderId = String(body(created)['id']);
        const event = { eventId: `evt_${randomUUID()}`, orderId, result: 'SUCCEEDED' };
        const secret = { 'x-webhook-secret': TEST_WEBHOOK_SECRET };
        const before = (await call('GET', '/api/v1/licenses', { token })).json<unknown[]>().length;

        expect(code(await call('POST', '/api/v1/payments/webhook', { body: event }))).toBe(
          'INVALID_WEBHOOK_SECRET',
        );
        const paid = await call('POST', '/api/v1/payments/webhook', {
          body: event,
          headers: secret,
        });
        expect(body(paid)).toEqual({ received: true, outcome: 'PAID' });
        expect(paid.headers['x-process-id']).toBe(body(created)['processId']);
        const dup = await call('POST', '/api/v1/payments/webhook', {
          body: event,
          headers: secret,
        });
        expect(body(dup)['outcome']).toBe('DUPLICATE');
        const again = await call('POST', '/api/v1/payments/webhook', {
          body: { ...event, eventId: `evt_${randomUUID()}` },
          headers: secret,
        });
        expect(code(again)).toBe('ORDER_NOT_PAYABLE');

        const after = (await call('GET', '/api/v1/licenses', { token })).json<Json[]>();
        expect(after.length).toBe(before + 1);
        const order = body(await call('GET', `/api/v1/orders/${orderId}`, { token }));
        expect(order).toMatchObject({ status: 'PAID', planId: 'engine-quarterly' });
        expect(
          after.some((l) => l['key'] === order['licenseKey'] && l['durationDays'] === 90),
        ).toBe(true);
      });

      it('failed payment: order FAILED, no license key', async () => {
        const headers = { 'idempotency-key': randomUUID() };
        const orderId = String(
          body(
            await call('POST', '/api/v1/orders', {
              token,
              body: { planId: 'engine-monthly' },
              headers,
            }),
          )['id'],
        );
        const res = await call('POST', '/api/v1/payments/webhook', {
          body: { eventId: `evt_${randomUUID()}`, orderId, result: 'FAILED' },
          headers: { 'x-webhook-secret': TEST_WEBHOOK_SECRET },
        });
        expect(body(res)['outcome']).toBe('FAILED');
        expect(body(await call('GET', `/api/v1/orders/${orderId}`, { token }))).toMatchObject({
          status: 'FAILED',
          licenseKey: null,
        });
      });

      it('one buyer placing orders: the 21st in 10 minutes → 429; another buyer is not affected', async () => {
        const buyer = await signInToken(`many-${randomUUID()}@test.local`);
        const place = (who: string): Promise<LightMyRequestResponse> =>
          call('POST', '/api/v1/orders', {
            token: who,
            body: { planId: 'engine-monthly' },
            headers: { 'idempotency-key': `many-${randomUUID()}` },
          });
        for (let i = 0; i < 20; i += 1) expect((await place(buyer)).statusCode).toBe(201);
        const over = await place(buyer);
        expect(over.statusCode).toBe(429);
        expect(code(over)).toBe('TOO_MANY_REQUESTS');
        const other = await signInToken(`other-${randomUUID()}@test.local`);
        expect((await place(other)).statusCode).toBe(201);
      });

      it('another user cannot see my order (404, not 403); malformed id → 400', async () => {
        const { orderId } = await buyLicense();
        const e = `y-${randomUUID()}@test.local`;
        const stranger = await signInToken(e);
        expect(code(await call('GET', `/api/v1/orders/${orderId}`, { token: stranger }))).toBe(
          'NOT_FOUND',
        );
        expect(code(await call('GET', '/api/v1/orders/not-a-uuid', { token }))).toBe(
          'VALIDATION_ERROR',
        );
      });
    });

    describe('crypto payment (fake provider)', () => {
      const pay = async (
        invoice: Json,
        txid: string,
        value: string,
        signature?: string,
      ): Promise<LightMyRequestResponse> => {
        const query = new URLSearchParams({
          invoice: String(invoice['id']),
          coin: String(invoice['method']),
          txid_in: txid,
          address_in: String(invoice['address']),
          value_coin: value,
        }).toString();
        return call('GET', `/api/v1/payments/crypto/callback?${query}`, {
          headers: {
            'x-paygate-signature': signature ?? signFakeCallback(TEST_WEBHOOK_SECRET, query),
          },
        });
      };

      it('methods → invoice (price / 0.99 + fee) → two transactions → PAID with a key', async () => {
        const methods = (await call('GET', '/api/v1/payments/crypto-methods')).json<Json[]>();
        expect(methods.map((m) => m['id'])).toEqual([
          'trc20_usdt',
          'bep20_usdt',
          'bep20_usdc',
          'polygon_usdt',
          'polygon_usdc',
          'sol_usdt',
          'sol_usdc',
          'ton_usdt',
        ]);
        expect(methods[0]).toEqual({ id: 'trc20_usdt', network: 'TRC20', token: 'USDT' });

        const order = body(
          await call('POST', '/api/v1/orders', {
            token,
            body: { planId: 'ready-monthly', model: 'OW' },
            headers: { 'idempotency-key': randomUUID() },
          }),
        );
        const url = `/api/v1/orders/${String(order['id'])}/crypto`;
        const created = await call('POST', url, { token, body: { method: 'polygon_usdt' } });
        expect(created.statusCode).toBe(201);
        const invoice = body(created);
        expect(invoice).toMatchObject({
          method: 'polygon_usdt',
          amount: '16.18',
          orderId: order['id'],
        });
        const again = await call('POST', url, { token, body: { method: 'polygon_usdt' } });
        expect([again.statusCode, body(again)['id']]).toEqual([200, invoice['id']]);

        const first = await pay(invoice, 'tx-a', '10');
        expect([first.statusCode, first.body]).toEqual([200, 'ok']);
        expect(
          body(await call('GET', `/api/v1/orders/${String(order['id'])}`, { token }))['status'],
        ).toBe('PENDING');
        await pay(invoice, 'tx-b', '6.18');
        await pay(invoice, 'tx-b', '6.18'); // the provider repeats until "ok": credited once
        const paidOrder = body(
          await call('GET', `/api/v1/orders/${String(order['id'])}`, { token }),
        );
        expect(paidOrder['status']).toBe('PAID');
        expect(String(paidOrder['licenseKey'])).toMatch(/^OW-/);
      });

      it('card: services with own prices → the chosen service page → USDC on Polygon → PAID', async () => {
        const methods = (await call('GET', '/api/v1/payments/methods')).json<Json>();
        expect(methods['card']).toBe(true);
        expect((methods['crypto'] as Json[]).map((m) => m['id'])).toContain('trc20_usdt');

        const order = body(
          await call('POST', '/api/v1/orders', {
            token,
            body: { planId: 'engine-monthly' },
            headers: { 'idempotency-key': randomUUID() },
          }),
        );
        const services = await call('GET', `/api/v1/orders/${String(order['id'])}/card-providers`, {
          token,
        });
        expect(body(services)).toEqual([
          { provider: 'stripe', name: 'Stripe', amount: '11.71' },
          { provider: 'applepay', name: 'Apple Pay', amount: '12.09' },
        ]);
        const url = `/api/v1/orders/${String(order['id'])}/card`;
        const started = await call('POST', url, { token, body: { provider: 'applepay' } });
        expect(started.statusCode).toBe(201);
        const card = body(started);
        const invoice = card['invoice'] as Json;
        expect(invoice).toMatchObject({ method: 'card', amount: '12.09', status: 'AWAITING' });
        expect(String(card['url'])).toMatch(/^https:\/\/.*provider=applepay/);
        const again = await call('POST', url, { token, body: { provider: 'applepay' } });
        expect([again.statusCode, (body(again)['invoice'] as Json)['id']]).toEqual([
          200,
          invoice['id'],
        ]);
        expect(code(await call('POST', url, { token, body: { provider: 'moonpay' } }))).toBe(
          'PAYMENT_METHOD_UNAVAILABLE',
        );
        expect(code(await call('POST', url, { token, body: {} }))).toBe('VALIDATION_ERROR');
        expect(
          code(await call('POST', url, { token: adminToken, body: { provider: 'applepay' } })),
        ).toBe('NOT_FOUND');

        // Arrives after the card service's fee: 80 % of 12.09 is enough.
        const paidCall = await pay({ ...invoice, method: 'polygon_usdc' }, 'tx-card', '10.5');
        expect([paidCall.statusCode, paidCall.body]).toEqual([200, 'ok']);
        const paidOrder = body(
          await call('GET', `/api/v1/orders/${String(order['id'])}`, { token }),
        );
        expect(paidOrder['status']).toBe('PAID');
        expect(String(paidOrder['licenseKey'])).toMatch(/^EN-/);
      });

      it('forged callback → 403; unknown method → 409; a foreign order → 404', async () => {
        const order = body(
          await call('POST', '/api/v1/orders', {
            token,
            body: { planId: 'engine-monthly' },
            headers: { 'idempotency-key': randomUUID() },
          }),
        );
        const url = `/api/v1/orders/${String(order['id'])}/crypto`;
        const invoice = body(await call('POST', url, { token, body: { method: 'trc20_usdt' } }));
        expect((await pay(invoice, 'tx-x', '11.13', 'forged')).statusCode).toBe(403);
        expect(code(await call('POST', url, { token, body: { method: 'erc20_usdt' } }))).toBe(
          'PAYMENT_METHOD_UNAVAILABLE',
        );
        expect(
          code(await call('POST', url, { token: adminToken, body: { method: 'trc20_usdt' } })),
        ).toBe('NOT_FOUND');
      });
    });

    describe('loader handshake (spec §4.6)', () => {
      it('BOUND → AUTHENTICATED → HWID_MISMATCH; expiry starts at activation', async () => {
        const { key } = await buyLicense();
        const bound = body(await handshake(key, 'HWID-CONTRACT-A'));
        expect(bound).toMatchObject({ status: 'OK', action: 'BOUND' });
        const expires = Date.parse(String(bound['expires_at']));
        expect(expires - Date.now()).toBeGreaterThan(29 * 86_400_000);
        expect(body(await handshake(key, 'HWID-CONTRACT-A'))['action']).toBe('AUTHENTICATED');
        expect(code(await handshake(key, 'HWID-CONTRACT-B'))).toBe('HWID_MISMATCH');
      });

      it('concurrent first handshakes from 5 devices: exactly one BOUND', async () => {
        const { key } = await buyLicense();
        const results = await Promise.all(
          ['1', '2', '3', '4', '5'].map((n) => handshake(key, `HWID-PARALLEL-${n}`)),
        );
        const actions = results.map((r) => body(r)['action'] ?? code(r));
        expect(actions.filter((a) => a === 'BOUND')).toHaveLength(1);
        expect(actions.filter((a) => a === 'HWID_MISMATCH')).toHaveLength(4);
      });

      it('unknown key → 404; malformed → 400', async () => {
        expect(code(await handshake('APP-0000-0000-0000', 'HWID-XXXX-0000'))).toBe('KEY_NOT_FOUND');
        expect(code(await handshake('nope', 'HWID-XXXX-0000'))).toBe('VALIDATION_ERROR');
      });
    });

    describe('configs', () => {
      it('PUT 201 then 200, GET, list, DELETE 204, then 404', async () => {
        const url = '/api/v1/configs/contract';
        expect((await call('PUT', url, { token, body: { payload: PAYLOAD } })).statusCode).toBe(
          201,
        );
        const replaced = await call('PUT', url, {
          token,
          body: { payload: { ...PAYLOAD, sensitivity: 0.1 } },
        });
        expect(replaced.statusCode).toBe(200);
        expect(body(await call('GET', url, { token }))['payload']).toMatchObject({
          sensitivity: 0.1,
          fpsLimit: null,
        });
        expect(
          (await call('GET', '/api/v1/configs', { token })).json<Json[]>().map((c) => c['name']),
        ).toContain('contract');
        expect((await call('DELETE', url, { token })).statusCode).toBe(204);
        expect(code(await call('GET', url, { token }))).toBe('NOT_FOUND');
      });

      it('invalid name → 400; invalid payload → 400; > 64 KiB → 413 PAYLOAD_TOO_LARGE', async () => {
        expect(code(await call('GET', '/api/v1/configs/bad name', { token }))).toBe(
          'VALIDATION_ERROR',
        );
        expect(
          code(
            await call('PUT', '/api/v1/configs/x', {
              token,
              body: { payload: { sensitivity: 2 } },
            }),
          ),
        ).toBe('VALIDATION_ERROR');
        const huge = await call('PUT', '/api/v1/configs/x', {
          token,
          body: { payload: { ...PAYLOAD, pad: 'x'.repeat(70_000) } },
        });
        expect([huge.statusCode, code(huge)]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
      });

      it('wrong content type → 415 UNSUPPORTED_MEDIA_TYPE (no framework codes leak, spec §3)', async () => {
        const res = await call('PUT', '/api/v1/configs/x', {
          token,
          body: 'plain',
          headers: { 'content-type': 'application/xml' },
        });
        expect([res.statusCode, code(res)]).toEqual([415, 'UNSUPPORTED_MEDIA_TYPE']);
      });
    });

    describe('admin', () => {
      it('user → 403; anonymous → 401', async () => {
        expect(code(await call('GET', '/api/v1/admin/licenses', { token }))).toBe('FORBIDDEN');
        expect(code(await call('GET', '/api/v1/admin/licenses'))).toBe('UNAUTHENTICATED');
      });

      it('registry shows owner email; status filter; query validation', async () => {
        const { key } = await buyLicense();
        const list = (
          await call('GET', '/api/v1/admin/licenses?limit=100', { token: adminToken })
        ).json<Json[]>();
        expect(list.find((l) => l['key'] === key)?.['ownerEmail']).toBe(email);
        const banned = (
          await call('GET', '/api/v1/admin/licenses?status=BANNED&limit=100', { token: adminToken })
        ).json<Json[]>();
        expect(banned.every((l) => l['status'] === 'BANNED')).toBe(true);
        expect(
          code(await call('GET', '/api/v1/admin/licenses?limit=0', { token: adminToken })),
        ).toBe('VALIDATION_ERROR');
      });

      it('support: admin finds an order by the key the buyer quotes, opens it; a buyer cannot', async () => {
        const { orderId, key } = await buyLicense();
        const list = await call('GET', `/api/v1/admin/orders?key=${key.toLowerCase()}`, {
          token: adminToken,
        });
        expect(list.statusCode).toBe(200);
        expect(list.json<Json[]>().map((o) => [o['id'], o['ownerEmail'], o['licenseKey']])).toEqual(
          [[orderId, email.toLowerCase(), key]],
        );
        const one = await call('GET', `/api/v1/admin/orders/${orderId}`, { token: adminToken });
        expect(body(one)).toMatchObject({
          id: orderId,
          status: 'PAID',
          license: { key },
          invoices: [],
        });
        expect(code(await call('GET', `/api/v1/admin/orders/${orderId}`, { token }))).toBe(
          'FORBIDDEN',
        );
        expect(
          code(await call('GET', '/api/v1/admin/orders?status=LOST', { token: adminToken })),
        ).toBe('VALIDATION_ERROR');
        const refund = (payload: unknown): Promise<LightMyRequestResponse> =>
          call('POST', `/api/v1/admin/payments/extra/${randomUUID()}/refund`, {
            token: adminToken,
            body: payload,
          });
        expect(code(await refund({ amount: '-1' }))).toBe('VALIDATION_ERROR');
        expect(code(await refund({ amount: '1.5', note: 'tx' }))).toBe('NOT_FOUND');
      });

      it('admin finds a user by part of the email, issues to the found id, filters the registry by email', async () => {
        const part = email.slice(0, 20).toUpperCase(); // typed in any case
        const res = await call('GET', `/api/v1/admin/users?email=${encodeURIComponent(part)}`, {
          token: adminToken,
        });
        expect(res.statusCode).toBe(200);
        const users = res.json<Json[]>();
        expect(users).toHaveLength(1);
        const [found] = users;
        expect(found).toMatchObject({ id: userId, email, role: 'USER' });

        await call('POST', '/api/v1/admin/licenses', {
          token: adminToken,
          body: { durationDays: 3, userId: found?.['id'] },
        });
        const again = (
          await call('GET', `/api/v1/admin/users?email=${encodeURIComponent(email)}`, {
            token: adminToken,
          })
        ).json<Json[]>();
        expect(again[0]?.['licenseCount']).toBe(Number(found?.['licenseCount']) + 1);

        const registry = (
          await call('GET', `/api/v1/admin/licenses?limit=100&email=${encodeURIComponent(part)}`, {
            token: adminToken,
          })
        ).json<Json[]>();
        expect(registry.length).toBe(again[0]?.['licenseCount']);
        expect(registry.every((l) => l['ownerEmail'] === email)).toBe(true);

        expect(code(await call('GET', '/api/v1/admin/users', { token }))).toBe('FORBIDDEN');
        expect(
          code(await call('GET', '/api/v1/admin/users?limit=101', { token: adminToken })),
        ).toBe('VALIDATION_ERROR');
      });

      it('issue → ban → handshake KEY_BANNED; reset-hwid → new device BOUND with the same expiry', async () => {
        const issued = body(
          await call('POST', '/api/v1/admin/licenses', {
            token: adminToken,
            body: { durationDays: 3, userId },
          }),
        );
        expect(issued).toMatchObject({ status: 'UNACTIVATED', durationDays: 3, tier: 'ENGINE' });
        expect(String(issued['key'])).toMatch(/^EN-/);
        const first = body(await handshake(String(issued['key']), 'HWID-ADMIN-0001'));

        const reset = await call(
          'POST',
          `/api/v1/admin/licenses/${String(issued['id'])}/reset-hwid`,
          {
            token: adminToken,
          },
        );
        expect(body(reset)['hwid']).toBeNull();
        const rebound = body(await handshake(String(issued['key']), 'HWID-ADMIN-0002'));
        expect(rebound).toMatchObject({ action: 'BOUND', expires_at: first['expires_at'] });

        await call('POST', `/api/v1/admin/licenses/${String(issued['id'])}/ban`, {
          token: adminToken,
        });
        expect(code(await handshake(String(issued['key']), 'HWID-ADMIN-0002'))).toBe('KEY_BANNED');
      });

      it('admin issues a Ready Engine key: RE- prefix (no ready model), handshake reports READY_ENGINE', async () => {
        const issued = body(
          await call('POST', '/api/v1/admin/licenses', {
            token: adminToken,
            body: { durationDays: 3, userId, tier: 'READY_ENGINE' },
          }),
        );
        expect(issued).toMatchObject({ tier: 'READY_ENGINE' });
        expect(String(issued['key'])).toMatch(/^RE-/);
        const hs = body(await handshake(String(issued['key']), 'HWID-ADMIN-RE01'));
        expect(hs).toMatchObject({ tier: 'READY_ENGINE', model: null });
        const withModel = body(
          await call('POST', '/api/v1/admin/licenses', {
            token: adminToken,
            body: { durationDays: 3, userId, tier: 'READY_ENGINE', model: 'RW' },
          }),
        );
        expect(withModel).toMatchObject({ tier: 'READY_ENGINE', model: 'RW' });
        expect(String(withModel['key'])).toMatch(/^RW-/);
      });

      it('admin issues a batch of unowned keys: one request, all different, each works in the loader', async () => {
        const res = await call('POST', '/api/v1/admin/licenses/batch', {
          token: adminToken,
          body: { count: 3, durationDays: 7, tier: 'READY_ENGINE', model: 'AL' },
        });
        expect(res.statusCode).toBe(201);
        const batch = res.json<Json[]>();
        expect(batch).toHaveLength(3);
        expect(new Set(batch.map((l) => l['key'])).size).toBe(3);
        for (const l of batch) {
          expect(l).toMatchObject({ tier: 'READY_ENGINE', model: 'AL', status: 'UNACTIVATED' });
          expect(String(l['key'])).toMatch(/^AL-/);
        }
        const hs = body(await handshake(String(batch[0]?.['key']), 'HWID-BATCH-0001'));
        expect(hs).toMatchObject({ action: 'BOUND', model: 'AL' });

        const bad = async (b: Json, token = adminToken): Promise<unknown> =>
          code(await call('POST', '/api/v1/admin/licenses/batch', { token, body: b }));
        expect(await bad({ count: 0, durationDays: 7 })).toBe('VALIDATION_ERROR');
        expect(await bad({ count: 101, durationDays: 7 })).toBe('VALIDATION_ERROR');
        expect(await bad({ count: 2, durationDays: 7, tier: 'ENGINE', model: 'AL' })).toBe(
          'VALIDATION_ERROR',
        );
        expect(await bad({ count: 2, durationDays: 7 }, token)).toBe('FORBIDDEN');
        expect(
          code(
            await call('POST', '/api/v1/admin/licenses', {
              token: adminToken,
              body: { durationDays: 3, tier: 'GOLD' },
            }),
          ),
        ).toBe('VALIDATION_ERROR');
      });

      it('issue to a missing user → 404 on every data source (spec §4.10); unknown id → 404', async () => {
        const res = await call('POST', '/api/v1/admin/licenses', {
          token: adminToken,
          body: { durationDays: 3, userId: randomUUID() },
        });
        expect(code(res)).toBe('NOT_FOUND');
        expect(
          code(
            await call('POST', `/api/v1/admin/licenses/${randomUUID()}/ban`, { token: adminToken }),
          ),
        ).toBe('NOT_FOUND');
      });
    });
  });
}
