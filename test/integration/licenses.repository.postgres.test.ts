import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPostgresAuthRepository } from '../../src/modules/auth/auth.repository.postgres.js';
import type { LicensesRepository } from '../../src/modules/licenses/licenses.repository.js';
import { createPostgresLicensesRepository } from '../../src/modules/licenses/licenses.repository.postgres.js';
import { createContext, runWithContext } from '../../src/shared/context.js';
import { createDb, type Db } from '../../src/shared/db/client.js';
import type { UserRecord } from '@lch/auth-core';
import { AppError } from '../../src/shared/errors.js';
import { generateLicenseKey } from '../../src/shared/license-key.js';

describe('postgres licenses repository (transactions, idempotency, N+1)', () => {
  let sql: Db;
  let repo: LicensesRepository;
  let user: UserRecord;

  beforeAll(async () => {
    sql = createDb({ url: inject('databaseUrl'), max: 10, statementTimeoutMs: 5000 });
    repo = createPostgresLicensesRepository(sql);
    user = await createPostgresAuthRepository(sql).ensureUserByEmail(
      `lic-${randomUUID()}@test.local`,
      'USER',
    );
  });
  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  const newOrder = (
    key = randomUUID(),
    planId = 'engine-monthly',
  ): ReturnType<LicensesRepository['createOrder']> =>
    repo.createOrder({
      userId: user.id,
      planId,
      amountCents: 999,
      idempotencyKey: key,
      processId: randomUUID(),
    });

  async function codeOf(p: Promise<unknown>): Promise<string | null> {
    return p.then(
      () => null,
      (e: unknown) => (e instanceof AppError ? e.code : `non-AppError ${String(e)}`),
    );
  }

  it('10 concurrent createOrder with one Idempotency-Key → one row, all callers get the same order', async () => {
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 10 }, () => newOrder(key)));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.order.id)).size).toBe(1);
    const [{ count } = { count: -1 }] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM orders WHERE idempotency_key = ${key}`;
    expect(count).toBe(1);
  });

  it('10 concurrent webhooks (different event ids) for one order → exactly one PAID and one license', async () => {
    const { order } = await newOrder();
    const settled = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        repo.applyPayment({
          eventId: `evt_${randomUUID()}`,
          orderId: order.id,
          result: 'SUCCEEDED',
          generateKey: generateLicenseKey,
        }),
      ),
    );
    const outcomes = settled.map((s) =>
      s.status === 'fulfilled'
        ? s.value.kind
        : s.reason instanceof AppError
          ? s.reason.code
          : 'OTHER',
    );
    expect(outcomes.filter((o) => o === 'PAID')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'ORDER_NOT_PAYABLE')).toHaveLength(9);
    const licenses = await sql`SELECT id FROM licenses WHERE order_id = ${order.id}`;
    expect(licenses).toHaveLength(1);
    const events = await sql`SELECT event_id FROM payment_events WHERE order_id = ${order.id}`;
    expect(events).toHaveLength(1); // rejected events were rolled back, not stored
  });

  it('10 concurrent deliveries of the SAME event → one PAID, nine DUPLICATE', async () => {
    const { order } = await newOrder();
    const eventId = `evt_${randomUUID()}`;
    const outcomes = await Promise.all(
      Array.from({ length: 10 }, () =>
        repo.applyPayment({
          eventId,
          orderId: order.id,
          result: 'SUCCEEDED',
          generateKey: generateLicenseKey,
        }),
      ),
    );
    expect(outcomes.filter((o) => o.kind === 'PAID')).toHaveLength(1);
    expect(outcomes.filter((o) => o.kind === 'DUPLICATE')).toHaveLength(9);
  });

  it('plan reference data after migrations: legacy plans retired, the database guards the term', async () => {
    const statuses = await sql<{ id: string; status: string }[]>`
      SELECT id, status FROM plans WHERE id IN ('monthly', 'quarterly', 'yearly') ORDER BY id`;
    expect(statuses.every((p) => p.status === 'RETIRED')).toBe(true);
    expect((await repo.listPlans()).map((p) => p.id)).toEqual([
      'engine-monthly',
      'engine-quarterly',
      'ready-monthly',
      'ready-quarterly',
      'lifetime',
    ]);
    // CHECK plans_duration_matches_kind: lifetime has no term, a subscription always has one.
    const violation = (p: Promise<unknown>): Promise<unknown> =>
      p.then(
        () => null,
        (e: unknown) => (e as { constraint_name?: string }).constraint_name,
      );
    expect(
      await violation(sql`
        INSERT INTO plans (id, name, kind, duration_days, price_cents)
        VALUES ('bad-lifetime', 'x', 'LIFETIME', 30, 0)`),
    ).toBe('plans_duration_matches_kind');
    expect(
      await violation(sql`
        INSERT INTO plans (id, name, kind, duration_days, price_cents)
        VALUES ('bad-sub', 'x', 'SUBSCRIPTION', NULL, 0)`),
    ).toBe('plans_duration_matches_kind');
  });

  it('payment copies the plan tier into the license and the key prefix follows it', async () => {
    const { order } = await newOrder(randomUUID(), 'ready-quarterly');
    const outcome = await repo.applyPayment({
      eventId: `evt_${randomUUID()}`,
      orderId: order.id,
      result: 'SUCCEEDED',
      generateKey: generateLicenseKey,
    });
    expect(outcome.kind === 'PAID' && outcome.licenseKey).toMatch(/^RE-/);
    const [row] = await sql<{ tier: string; durationDays: number }[]>`
      SELECT tier, duration_days FROM licenses WHERE order_id = ${order.id}`;
    expect(row).toEqual({ tier: 'READY_ENGINE', durationDays: 90 });
  });

  it('the owner email of a license (letter of an issued key); null without an owner', async () => {
    const owned = await repo.issueLicense({
      userId: user.id,
      tier: 'READY_ENGINE',
      durationDays: 30,
      generateKey: generateLicenseKey,
    });
    const free = await repo.issueLicense({
      userId: null,
      tier: 'READY_ENGINE',
      durationDays: 30,
      generateKey: generateLicenseKey,
    });
    expect(await repo.findLicenseOwnerEmail(owned.id)).toBe(user.email);
    expect(await repo.findLicenseOwnerEmail(free.id)).toBeNull();
    expect(await repo.findLicenseOwnerEmail(randomUUID())).toBeNull();
  });

  it('license key collision is resolved inside the transaction (ON CONFLICT + regenerate)', async () => {
    const taken = (
      await repo.issueLicense({
        userId: null,
        tier: 'ENGINE',
        durationDays: 1,
        generateKey: generateLicenseKey,
      })
    ).key;
    const fresh = generateLicenseKey('ENGINE');
    const keys = [taken, taken, fresh];
    const { order } = await newOrder();

    const outcome = await repo.applyPayment({
      eventId: `evt_${randomUUID()}`,
      orderId: order.id,
      result: 'SUCCEEDED',
      generateKey: () => keys.shift() ?? generateLicenseKey('ENGINE'),
    });

    expect(outcome).toEqual({ kind: 'PAID', licenseKey: fresh });
  });

  it('gives up after 5 colliding keys and rolls the whole payment back', async () => {
    const taken = (
      await repo.issueLicense({
        userId: null,
        tier: 'ENGINE',
        durationDays: 1,
        generateKey: generateLicenseKey,
      })
    ).key;
    const { order } = await newOrder();
    const eventId = `evt_${randomUUID()}`;

    await expect(
      repo.applyPayment({
        eventId,
        orderId: order.id,
        result: 'SUCCEEDED',
        generateKey: () => taken,
      }),
    ).rejects.toThrow(/unique license key in 5 attempts/);

    const [row] = await sql<{ status: string }[]>`SELECT status FROM orders WHERE id = ${order.id}`;
    expect(row?.status).toBe('PENDING');
    expect(await sql`SELECT 1 FROM payment_events WHERE event_id = ${eventId}`).toHaveLength(0);
  });

  it('webhook for an unknown order → NOT_FOUND (no FK error leaks)', async () => {
    const call = repo.applyPayment({
      eventId: `evt_${randomUUID()}`,
      orderId: randomUUID(),
      result: 'SUCCEEDED',
      generateKey: generateLicenseKey,
    });
    expect(await codeOf(call)).toBe('NOT_FOUND');
  });

  it('admin registry costs ONE query regardless of page size (N+1 regression, spec §4.8)', async () => {
    for (let i = 0; i < 25; i += 1) {
      await repo.issueLicense({
        userId: user.id,
        tier: 'ENGINE',
        durationDays: 1,
        generateKey: generateLicenseKey,
      });
    }
    const ctx = createContext();
    const page = await runWithContext(ctx, () => repo.listLicenses({ limit: 25, offset: 0 }));
    expect(page).toHaveLength(25);
    expect(page.filter((l) => l.ownerEmail === user.email).length).toBeGreaterThan(0);
    expect(ctx.dbQueries).toBe(1);
  });

  it('findOrder joins the license key; unknown → null', async () => {
    const { order } = await newOrder();
    expect((await repo.findOrder(order.id))?.licenseKey).toBeNull();
    const outcome = await repo.applyPayment({
      eventId: `evt_${randomUUID()}`,
      orderId: order.id,
      result: 'SUCCEEDED',
      generateKey: generateLicenseKey,
    });
    expect((await repo.findOrder(order.id))?.licenseKey).toBe(
      outcome.kind === 'PAID' ? outcome.licenseKey : 'x',
    );
    expect(await repo.findOrder(randomUUID())).toBeNull();
  });

  describe('crypto invoices (migrations 004–005)', () => {
    const newInvoice = async (
      orderId: string,
      method = 'trc20_usdt',
      amountDue = '11.13',
    ): ReturnType<LicensesRepository['createCryptoInvoice']> => {
      const id = randomUUID();
      return repo.createCryptoInvoice({
        id,
        orderId,
        method,
        amountDue,
        addressIn: `ADDR-${id}`,
        ipnToken: `ipn-${id}`,
        expiresAt: new Date(Date.now() + 30 * 60_000),
      });
    };
    const receive = (
      invoiceId: string,
      txid: string,
      valueCoin: string,
    ): ReturnType<LicensesRepository['recordCryptoReceipt']> =>
      repo.recordCryptoReceipt({
        invoiceId,
        txid,
        valueCoin,
        minPaidRatio: 0.98,
        generateKey: generateLicenseKey,
      });

    it('create is idempotent by (order, network) and reports what each invoice received, in one query', async () => {
      const { order } = await newOrder();
      const first = await newInvoice(order.id);
      expect(first).toMatchObject({ amountDue: '11.13', received: '0', paidAt: null });
      expect(first.expiresAt).toBeInstanceOf(Date);
      expect((await newInvoice(order.id)).id).toBe(first.id);
      await newInvoice(order.id, 'ton_usdt');
      expect(await receive(first.id, 'tx-1', '4.5')).toMatchObject({ kind: 'PARTIAL' });

      const ctx = createContext();
      const views = await runWithContext(ctx, () => repo.listCryptoInvoices(order.id));
      expect(ctx.dbQueries).toBe(1);
      expect(views.map((v) => [v.method, v.received])).toEqual(
        expect.arrayContaining([
          ['trc20_usdt', '4.5'],
          ['ton_usdt', '0'],
        ]),
      );
    });

    it('renewal changes amount and expiry only while nothing was received', async () => {
      const { order } = await newOrder();
      const invoice = await newInvoice(order.id);
      const later = new Date(Date.now() + 60 * 60_000);
      const renewed = await repo.renewCryptoInvoice({
        id: invoice.id,
        amountDue: '11.170000',
        expiresAt: later,
      });
      expect(renewed).toMatchObject({
        id: invoice.id,
        addressIn: invoice.addressIn,
        amountDue: '11.17',
      });
      expect(renewed.expiresAt?.getTime()).toBe(later.getTime());

      await receive(invoice.id, 'tx-1', '1');
      const kept = await repo.renewCryptoInvoice({
        id: invoice.id,
        amountDue: '20',
        expiresAt: new Date(),
      });
      expect(kept).toMatchObject({ amountDue: '11.17', received: '1' });
      expect(
        await codeOf(
          repo.renewCryptoInvoice({ id: randomUUID(), amountDue: '1', expiresAt: later }),
        ),
      ).toBe('NOT_FOUND');
    });

    it('the paying invoice is marked; extra money is listed for a refund in one query', async () => {
      const { order } = await newOrder();
      const tron = await newInvoice(order.id, 'trc20_usdt');
      const ton = await newInvoice(order.id, 'ton_usdt');
      expect(await receive(tron.id, 'tx-a', '15')).toMatchObject({ kind: 'PAID' });
      expect(await receive(ton.id, 'tx-b', '11.13')).toMatchObject({ kind: 'LATE' });
      const views = await repo.listCryptoInvoices(order.id);
      expect(views.find((v) => v.id === tron.id)?.paidAt).toBeInstanceOf(Date);
      expect(views.find((v) => v.id === ton.id)?.paidAt).toBeNull();

      const ctx = createContext();
      const extra = await runWithContext(ctx, () =>
        repo.listExtraPayments({ minExtra: '1', limit: 100, offset: 0 }),
      );
      expect(ctx.dbQueries).toBe(1);
      const mine = extra.filter((e) => e.orderId === order.id);
      expect(mine.map((e) => [e.method, e.extra, e.paidOrder, e.txids, e.ownerEmail])).toEqual(
        expect.arrayContaining([
          ['trc20_usdt', '3.87', true, ['tx-a'], user.email],
          ['ton_usdt', '11.13', false, ['tx-b'], user.email],
        ]),
      );
      expect(mine).toHaveLength(2);
      const big = await repo.listExtraPayments({ minExtra: '5', limit: 100, offset: 0 });
      expect(big.filter((e) => e.orderId === order.id).map((e) => e.method)).toEqual(['ton_usdt']);
    });

    it('purchase receipt: buyer email, key, plan and what arrived, in one query; not paid → null', async () => {
      const { order } = await newOrder(randomUUID(), 'ready-monthly');
      expect(await repo.findPurchaseReceipt(order.id)).toBeNull();
      const invoice = await newInvoice(order.id, 'ton_usdt', '16.18');
      await receive(invoice.id, 'tx-1', '10');
      const paid = await receive(invoice.id, 'tx-2', '6.18');

      const ctx = createContext();
      const receipt = await runWithContext(ctx, () => repo.findPurchaseReceipt(order.id));
      expect(ctx.dbQueries).toBe(1);
      expect(receipt).toMatchObject({
        orderId: order.id,
        email: user.email,
        licenseKey: paid.kind === 'PAID' ? paid.licenseKey : 'x',
        tier: 'READY_ENGINE',
        planId: 'ready-monthly',
        planName: 'Ready Engine',
        durationDays: 30,
        priceCents: 999,
        crypto: { method: 'ton_usdt', received: '16.18' },
      });
      expect(receipt?.paidAt).toBeInstanceOf(Date);

      const { order: byWebhook } = await newOrder();
      await repo.applyPayment({
        eventId: `evt_${randomUUID()}`,
        orderId: byWebhook.id,
        result: 'SUCCEEDED',
        generateKey: generateLicenseKey,
      });
      expect((await repo.findPurchaseReceipt(byWebhook.id))?.crypto).toBeNull();
    });

    it('admin: orders by key and email in one query; one order with transactions; refund marks', async () => {
      const { order } = await newOrder();
      const tron = await newInvoice(order.id, 'trc20_usdt');
      const ton = await newInvoice(order.id, 'ton_usdt');
      const paid = await receive(tron.id, 'tx-a', '15');
      await receive(ton.id, 'tx-b', '11.13');
      const key = paid.kind === 'PAID' ? paid.licenseKey : 'x';

      const ctx = createContext();
      const byKey = await runWithContext(ctx, () =>
        repo.listAdminOrders({
          licenseKey: key,
          email: user.email.slice(0, 8),
          limit: 10,
          offset: 0,
        }),
      );
      expect(ctx.dbQueries).toBe(1);
      expect(byKey.map((o) => [o.id, o.ownerEmail, o.licenseKey, o.cryptoReceived])).toEqual([
        [order.id, user.email, key, '26.13'],
      ]);
      expect(
        await repo.listAdminOrders({ licenseKey: 'EN-0000-0000-0000', limit: 10, offset: 0 }),
      ).toEqual([]);

      expect(
        await repo.markRefunded({ invoiceId: tron.id, amount: null, note: '0xrefund' }),
      ).toEqual({ invoiceId: tron.id, refunded: '3.87', remaining: '0' });
      expect(await repo.markRefunded({ invoiceId: ton.id, amount: '1.5', note: null })).toEqual({
        invoiceId: ton.id,
        refunded: '1.5',
        remaining: '9.63',
      });
      expect(await codeOf(repo.markRefunded({ invoiceId: ton.id, amount: '10', note: null }))).toBe(
        'REFUND_NOT_ALLOWED',
      );
      const extra = (await repo.listExtraPayments({ minExtra: '0.01', limit: 100, offset: 0 }))
        .filter((e) => e.orderId === order.id)
        .map((e) => [e.method, e.extra, e.refunded]);
      expect(extra).toEqual([['ton_usdt', '9.63', '1.5']]);

      const details = await repo.findAdminOrder(order.id);
      expect(details?.license?.key).toBe(key);
      const tronView = details?.invoices.find((i) => i.id === tron.id);
      expect(tronView).toMatchObject({
        received: '15',
        refundedCoin: '3.87',
        refundNote: '0xrefund',
      });
      expect(tronView?.receipts).toEqual([
        { txid: 'tx-a', valueCoin: '15', receivedAt: expect.any(Date) as Date },
      ]);
      expect(details?.invoices.find((i) => i.id === ton.id)?.receipts.map((r) => r.txid)).toEqual([
        'tx-b',
      ]);
      expect(await repo.findAdminOrder(randomUUID())).toBeNull();
    });
  });
});
