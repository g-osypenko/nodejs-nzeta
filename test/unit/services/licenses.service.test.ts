import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createFakePaymentProvider,
  fakeAddress,
  signFakeCallback,
} from '../../../src/modules/licenses/licenses.payments.fake.js';
import { createMemoryPurchaseMailer } from '../../../src/modules/licenses/licenses.mailer.js';
import { createDisabledPaymentProvider } from '../../../src/modules/licenses/licenses.payments.none.js';
import { createMemoryLicensesRepository } from '../../../src/modules/licenses/licenses.repository.memory.js';
import {
  CARD_MIN_PAID_RATIO,
  createLicensesService,
  cryptoPaymentAt,
  grossUpCents,
  type CryptoPayment,
  type LicensesService,
} from '../../../src/modules/licenses/licenses.service.js';
import { createContext, type AuthUser } from '../../../src/shared/context.js';
import { createMemoryStore, type MemoryStore } from '../../../src/shared/db/memory-store.js';
import type { ReadyModel } from '../../../src/shared/db/rows.js';
import { AppError } from '../../../src/shared/errors.js';
import { LICENSE_KEY_PATTERN } from '../../../src/shared/license-key.js';
import { asUser, runAs, seedLicense, seedUser } from '../../support/fixtures.js';

const SECRET = 'unit-webhook-secret-0001';
const LINKS = { appBaseUrl: 'https://shop.test', supportUrl: 'https://discord.gg/support' };

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  return p.then(
    () => null,
    (e: unknown) => (e instanceof AppError ? e.code : String(e)),
  );
}

describe('licenses.service', () => {
  let store: MemoryStore;
  let svc: LicensesService;
  let alice: AuthUser;
  let bob: AuthUser;
  let admin: AuthUser;
  let purchases: ReturnType<typeof createMemoryPurchaseMailer>;

  beforeEach(() => {
    store = createMemoryStore();
    purchases = createMemoryPurchaseMailer(LINKS);
    svc = createLicensesService({
      cardProviderFeeRate: 0.04,
      repo: createMemoryLicensesRepository(store),
      webhookSecret: SECRET,
      mailer: purchases.mailer,
      payments: createFakePaymentProvider(SECRET),
    });
    alice = asUser(seedUser(store));
    bob = asUser(seedUser(store));
    admin = asUser(seedUser(store, { role: 'ADMIN' }));
  });

  /** A Ready Engine plan gets the OW model unless the test passes another (or null). */
  const order = (
    user: AuthUser,
    planId = 'engine-monthly',
    key = 'idem-key-0001',
    model: ReadyModel | null = planId.startsWith('ready') ? 'OW' : null,
  ): ReturnType<LicensesService['createOrder']> =>
    runAs(user, () => svc.createOrder(planId, key, model));
  const pay = (
    orderId: string,
    eventId = 'evt-1',
    result: 'SUCCEEDED' | 'FAILED' = 'SUCCEEDED',
  ): ReturnType<LicensesService['handleWebhook']> =>
    runAs(null, () => svc.handleWebhook(SECRET, { eventId, orderId, result }));

  describe('plans & orders', () => {
    it('lists the shop: subscriptions by tier and term, lifetime last; retired plans hidden', async () => {
      expect((await svc.listPlans()).map((p) => [p.id, p.durationDays, p.priceCents])).toEqual([
        ['engine-monthly', 30, 1100],
        ['engine-quarterly', 90, 3000],
        ['ready-monthly', 30, 1600],
        ['ready-quarterly', 90, 4300],
        ['lifetime', null, 0],
      ]);
    });

    it('createOrder: a plan that is not on sale (coming soon, retired) → PLAN_NOT_AVAILABLE, no order', async () => {
      expect(await codeOf(order(alice, 'lifetime'))).toBe('PLAN_NOT_AVAILABLE');
      expect(await codeOf(order(alice, 'monthly', 'idem-key-0002'))).toBe('PLAN_NOT_AVAILABLE');
      expect(store.orders.size).toBe(0);
    });

    it('payment issues a key of the plan: the ready model code for Ready Engine, EN- for Engine', async () => {
      const ready = await order(alice, 'ready-monthly', 'idem-ready-1', 'RW');
      const engine = await order(alice, 'engine-monthly', 'idem-engine-1');
      expect([ready.order.model, engine.order.model]).toEqual(['RW', null]);
      const r = await pay(ready.order.id, 'evt-ready');
      const e = await pay(engine.order.id, 'evt-engine');
      expect(r.kind === 'PAID' && r.licenseKey).toMatch(/^RW-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
      expect(e.kind === 'PAID' && e.licenseKey).toMatch(/^EN-/);
      const issued = [...store.licenses.values()].map((l) => [l.orderId, l.tier, l.model]);
      expect(issued).toEqual(
        expect.arrayContaining([
          [ready.order.id, 'READY_ENGINE', 'RW'],
          [engine.order.id, 'ENGINE', null],
        ]),
      );
    });

    it('createOrder: Ready Engine needs a ready model, Engine takes none → VALIDATION_ERROR, no order', async () => {
      expect(await codeOf(order(alice, 'ready-monthly', 'idem-m-1', null))).toBe(
        'VALIDATION_ERROR',
      );
      expect(await codeOf(order(alice, 'engine-monthly', 'idem-m-2', 'AL'))).toBe(
        'VALIDATION_ERROR',
      );
      expect(store.orders.size).toBe(0);
      const al = await order(alice, 'ready-quarterly', 'idem-m-3', 'AL');
      expect(al.order).toMatchObject({ planId: 'ready-quarterly', model: 'AL' });
      // The same key with another model is another request.
      expect(await codeOf(order(alice, 'ready-quarterly', 'idem-m-3', 'OW'))).toBe(
        'IDEMPOTENCY_CONFLICT',
      );
    });

    it('createOrder: requires a user; unknown plan → NOT_FOUND', async () => {
      expect(
        await codeOf(runAs(null, () => svc.createOrder('engine-monthly', 'k-00000001', null))),
      ).toBe('UNAUTHENTICATED');
      expect(await codeOf(order(alice, 'no-such-plan'))).toBe('NOT_FOUND');
    });

    it('createOrder prices from the plan and records the request business process', async () => {
      const ctx = createContext({ processId: 'proc-checkout-1' });
      const { order: o, created } = await runAs(
        alice,
        () => svc.createOrder('ready-quarterly', 'k-1', 'OW'),
        ctx,
      );
      expect(created).toBe(true);
      expect(o).toMatchObject({
        userId: alice.id,
        planId: 'ready-quarterly',
        amountCents: 4300,
        status: 'PENDING',
      });
      expect(o.processId).toBe('proc-checkout-1');
    });

    it('replay with the same key returns the same order and re-joins its business process', async () => {
      const first = await runAs(
        alice,
        () => svc.createOrder('engine-monthly', 'k-1', null),
        createContext({ processId: 'p-1' }),
      );
      const ctx = createContext({ processId: 'p-retry' });
      const replay = await runAs(alice, () => svc.createOrder('engine-monthly', 'k-1', null), ctx);
      expect(replay).toEqual({ order: first.order, created: false });
      expect(ctx.processId).toBe('p-1');
      expect(store.orders.size).toBe(1);
    });

    it('same key for a different plan → IDEMPOTENCY_CONFLICT; keys are per user', async () => {
      await order(alice, 'engine-monthly', 'shared-key');
      expect(await codeOf(order(alice, 'ready-quarterly', 'shared-key'))).toBe(
        'IDEMPOTENCY_CONFLICT',
      );
      const bobs = await order(bob, 'ready-quarterly', 'shared-key');
      expect(bobs.created).toBe(true);
    });

    it('getOrder: owner and admin see it; another user gets NOT_FOUND (existence not revealed)', async () => {
      const { order: o } = await order(alice);
      expect((await runAs(alice, () => svc.getOrder(o.id))).id).toBe(o.id);
      expect((await runAs(admin, () => svc.getOrder(o.id))).id).toBe(o.id);
      expect(await codeOf(runAs(bob, () => svc.getOrder(o.id)))).toBe('NOT_FOUND');
      expect(
        await codeOf(runAs(alice, () => svc.getOrder('00000000-0000-4000-8000-000000000000'))),
      ).toBe('NOT_FOUND');
    });
  });

  describe('payment webhook', () => {
    it.each([
      ['wrong secret of equal length', 'unit-webhook-secret-0002'],
      ['shorter secret', 'x'],
      ['empty secret', ''],
    ])('%s → INVALID_WEBHOOK_SECRET, nothing changes', async (_case, secret) => {
      const { order: o } = await order(alice);
      const call = svc.handleWebhook(secret, { eventId: 'e', orderId: o.id, result: 'SUCCEEDED' });
      expect(await codeOf(runAs(null, () => call))).toBe('INVALID_WEBHOOK_SECRET');
      expect(store.orders.get(o.id)?.status).toBe('PENDING');
      expect(store.paymentEvents.size).toBe(0);
    });

    it('unknown order → NOT_FOUND', async () => {
      expect(await codeOf(pay('00000000-0000-4000-8000-000000000000'))).toBe('NOT_FOUND');
    });

    it('SUCCEEDED: order PAID, exactly one UNACTIVATED license for the buyer with the plan duration', async () => {
      const { order: o } = await order(alice, 'engine-quarterly');
      const ctx = createContext({ processId: 'webhook-own' });
      const outcome = await runAs(
        null,
        () => svc.handleWebhook(SECRET, { eventId: 'e1', orderId: o.id, result: 'SUCCEEDED' }),
        ctx,
      );

      expect(outcome.kind).toBe('PAID');
      expect(ctx.processId).toBe(o.processId); // webhook joined the checkout process
      expect(store.orders.get(o.id)).toMatchObject({ status: 'PAID' });
      expect(store.orders.get(o.id)?.paidAt).toBeInstanceOf(Date);
      const licenses = [...store.licenses.values()];
      expect(licenses).toHaveLength(1);
      expect(licenses[0]).toMatchObject({
        userId: alice.id,
        orderId: o.id,
        status: 'UNACTIVATED',
        hwid: null,
        durationDays: 90,
        expiresAt: null,
      });
      expect(outcome.kind === 'PAID' && outcome.licenseKey).toBe(licenses[0]?.key);
      expect(licenses[0]?.key).toMatch(LICENSE_KEY_PATTERN);
    });

    it('the same event again → DUPLICATE and still exactly one license', async () => {
      const { order: o } = await order(alice);
      await pay(o.id, 'e1');
      expect((await pay(o.id, 'e1')).kind).toBe('DUPLICATE');
      expect(store.licenses.size).toBe(1);
    });

    it('FAILED: order FAILED, no license; a later event for it → ORDER_NOT_PAYABLE', async () => {
      const { order: o } = await order(alice);
      expect((await pay(o.id, 'e1', 'FAILED')).kind).toBe('FAILED');
      expect(store.orders.get(o.id)?.status).toBe('FAILED');
      expect(store.licenses.size).toBe(0);
      expect(await codeOf(pay(o.id, 'e2'))).toBe('ORDER_NOT_PAYABLE');
      expect(store.paymentEvents.has('e2')).toBe(false); // rejected event is not recorded
    });

    it('a new event for an already PAID order → ORDER_NOT_PAYABLE, no second license', async () => {
      const { order: o } = await order(alice);
      await pay(o.id, 'e1');
      expect(await codeOf(pay(o.id, 'e2'))).toBe('ORDER_NOT_PAYABLE');
      expect(store.licenses.size).toBe(1);
    });

    it('getOrder after payment exposes the license key', async () => {
      const { order: o } = await order(alice);
      const outcome = await pay(o.id);
      const viewed = await runAs(alice, () => svc.getOrder(o.id));
      expect(outcome.kind === 'PAID' && viewed.licenseKey === outcome.licenseKey).toBe(true);
    });
  });

  describe('my licenses & admin', () => {
    it('myLicenses: only the caller’s, newest first; 401 when anonymous', async () => {
      const old = seedLicense(store, { userId: alice.id, createdAt: new Date('2030-01-01') });
      const recent = seedLicense(store, { userId: alice.id, createdAt: new Date('2030-02-01') });
      seedLicense(store, { userId: bob.id });
      expect((await runAs(alice, () => svc.myLicenses())).map((l) => l.id)).toEqual([
        recent.id,
        old.id,
      ]);
      expect(await codeOf(runAs(null, () => svc.myLicenses()))).toBe('UNAUTHENTICATED');
    });

    it('admin operations are FORBIDDEN for users and UNAUTHENTICATED for anonymous', async () => {
      const l = seedLicense(store);
      const ops = [
        (): Promise<unknown> => svc.adminList({ limit: 10, offset: 0 }),
        (): Promise<unknown> => svc.adminUsers({ limit: 10, offset: 0 }),
        (): Promise<unknown> =>
          svc.adminIssue({ userId: null, tier: 'ENGINE', model: null, durationDays: 1 }),
        (): Promise<unknown> => svc.adminBan(l.id),
        (): Promise<unknown> => svc.adminResetHwid(l.id),
      ];
      for (const op of ops) {
        expect(await codeOf(runAs(alice, op))).toBe('FORBIDDEN');
        expect(await codeOf(runAs(null, op))).toBe('UNAUTHENTICATED');
      }
      expect(store.licenses.get(l.id)?.status).toBe('UNACTIVATED');
    });

    it('adminList: owner email joined, status filter, newest first, limit/offset', async () => {
      const a1 = seedLicense(store, { userId: alice.id, createdAt: new Date('2030-01-01') });
      const a2 = seedLicense(store, {
        userId: alice.id,
        status: 'BANNED',
        createdAt: new Date('2030-01-02'),
      });
      const orphan = seedLicense(store, { userId: null, createdAt: new Date('2030-01-03') });

      const all = await runAs(admin, () => svc.adminList({ limit: 10, offset: 0 }));
      expect(all.map((l) => l.id)).toEqual([orphan.id, a2.id, a1.id]);
      expect(all.map((l) => l.ownerEmail)).toEqual([null, alice.email, alice.email]);

      const banned = await runAs(admin, () =>
        svc.adminList({ status: 'BANNED', limit: 10, offset: 0 }),
      );
      expect(banned.map((l) => l.id)).toEqual([a2.id]);

      const page2 = await runAs(admin, () => svc.adminList({ limit: 1, offset: 1 }));
      expect(page2.map((l) => l.id)).toEqual([a2.id]);
    });

    it('adminList: email filter matches part of the owner email, never ownerless licenses', async () => {
      const mine = seedLicense(store, { userId: alice.id });
      seedLicense(store, { userId: bob.id });
      seedLicense(store, { userId: null });

      const found = await runAs(admin, () =>
        svc.adminList({ email: alice.email.slice(0, 12), limit: 10, offset: 0 }),
      );
      expect(found.map((l) => l.id)).toEqual([mine.id]);
      const none = await runAs(admin, () =>
        svc.adminList({ email: 'no-such-owner', limit: 10, offset: 0 }),
      );
      expect(none).toEqual([]);
    });

    it('adminUsers: part of the email, license count per user, newest first, limit/offset', async () => {
      const carol = seedUser(store, {
        email: 'carol@shop.test',
        createdAt: new Date('2030-01-01'),
      });
      const dave = seedUser(store, { email: 'dave@shop.test', createdAt: new Date('2030-01-02') });
      seedUser(store, { email: 'erin@elsewhere.test', createdAt: new Date('2030-01-03') });
      seedLicense(store, { userId: carol.id });
      seedLicense(store, { userId: carol.id, status: 'BANNED' });
      seedLicense(store, { userId: null });

      const shop = await runAs(admin, () =>
        svc.adminUsers({ email: '@shop.', limit: 10, offset: 0 }),
      );
      expect(shop).toEqual([
        {
          id: dave.id,
          email: dave.email,
          role: 'USER',
          createdAt: dave.createdAt,
          licenseCount: 0,
        },
        {
          id: carol.id,
          email: carol.email,
          role: 'USER',
          createdAt: carol.createdAt,
          licenseCount: 2,
        },
      ]);

      const all = await runAs(admin, () => svc.adminUsers({ limit: 100, offset: 0 }));
      expect(all).toHaveLength(6); // alice, bob, admin + three above
      const second = await runAs(admin, () => svc.adminUsers({ limit: 1, offset: 1 }));
      expect(second.map((u) => u.id)).toEqual([dave.id]);
    });

    it('adminIssue: with or without owner; unknown owner → NOT_FOUND and nothing is created', async () => {
      const owned = await runAs(admin, () =>
        svc.adminIssue({ userId: alice.id, tier: 'ENGINE', model: null, durationDays: 14 }),
      );
      const free = await runAs(admin, () =>
        svc.adminIssue({ userId: null, tier: 'ENGINE', model: null, durationDays: 1 }),
      );
      expect(owned).toMatchObject({
        userId: alice.id,
        durationDays: 14,
        status: 'UNACTIVATED',
        orderId: null,
      });
      expect(free.userId).toBeNull();
      expect(owned.key).not.toBe(free.key);

      // The call must start INSIDE the admin's context (requireRole runs synchronously at call time).
      const missing = runAs(admin, () =>
        svc.adminIssue({
          userId: '00000000-0000-4000-8000-000000000000',
          tier: 'ENGINE',
          model: null,
          durationDays: 1,
        }),
      );
      expect(await codeOf(missing)).toBe('NOT_FOUND');

      // A replacement Ready Engine key may carry a ready model, like a bought one.
      const withModel = await runAs(admin, () =>
        svc.adminIssue({ userId: alice.id, tier: 'READY_ENGINE', model: 'AL', durationDays: 30 }),
      );
      expect(withModel).toMatchObject({ tier: 'READY_ENGINE', model: 'AL' });
      expect(withModel.key).toMatch(/^AL-/);
      const engineWithModel = runAs(admin, () =>
        svc.adminIssue({ userId: alice.id, tier: 'ENGINE', model: 'AL', durationDays: 30 }),
      );
      expect(await codeOf(engineWithModel)).toBe('VALIDATION_ERROR');
      expect(store.licenses.size).toBe(3);
    });

    it('adminIssueBatch: N unowned keys of one product and model, all different; admin only', async () => {
      const batch = await runAs(admin, () =>
        svc.adminIssueBatch({ count: 5, tier: 'READY_ENGINE', model: 'RW', durationDays: 30 }),
      );
      expect(batch).toHaveLength(5);
      expect(new Set(batch.map((l) => l.key)).size).toBe(5);
      for (const l of batch) {
        expect(l).toMatchObject({ userId: null, orderId: null, tier: 'READY_ENGINE', model: 'RW' });
        expect(l.key).toMatch(/^RW-/);
      }
      expect(
        await codeOf(
          runAs(admin, () =>
            svc.adminIssueBatch({ count: 2, tier: 'ENGINE', model: 'RW', durationDays: 30 }),
          ),
        ),
      ).toBe('VALIDATION_ERROR');
      expect(
        await codeOf(
          runAs(alice, () =>
            svc.adminIssueBatch({ count: 2, tier: 'ENGINE', model: null, durationDays: 30 }),
          ),
        ),
      ).toBe('FORBIDDEN');
      expect(store.licenses.size).toBe(5);
    });

    it('adminBan sets BANNED; adminResetHwid clears only the hwid; unknown id → NOT_FOUND', async () => {
      const l = seedLicense(store, {
        status: 'ACTIVE',
        hwid: 'HWID-1',
        expiresAt: new Date('2031-01-01'),
      });
      expect((await runAs(admin, () => svc.adminResetHwid(l.id))).hwid).toBeNull();
      expect(store.licenses.get(l.id)).toMatchObject({
        status: 'ACTIVE',
        expiresAt: new Date('2031-01-01'),
      });
      expect((await runAs(admin, () => svc.adminBan(l.id))).status).toBe('BANNED');

      const ghost = '00000000-0000-4000-8000-000000000000';
      expect(await codeOf(runAs(admin, () => svc.adminBan(ghost)))).toBe('NOT_FOUND');
      expect(await codeOf(runAs(admin, () => svc.adminResetHwid(ghost)))).toBe('NOT_FOUND');
    });
  });

  describe('crypto payments (fake provider)', () => {
    /** Signed callback the provider would send for a transaction to the invoice address. */
    const callback = (
      invoice: { id: string; method: string; address: string },
      txid: string,
      valueCoin: string,
      extra: Record<string, string> = {},
    ): ReturnType<LicensesService['handleCryptoCallback']> => {
      const params = new URLSearchParams({
        invoice: invoice.id,
        coin: invoice.method,
        txid_in: txid,
        address_in: invoice.address,
        value_coin: valueCoin,
        ...extra,
      }).toString();
      return runAs(null, () =>
        svc.handleCryptoCallback({
          rawQuery: params,
          signature: signFakeCallback(SECRET, params),
          keyId: undefined,
        }),
      );
    };
    const invoiceFor = async (
      planId = 'engine-monthly',
      method = 'trc20_usdt',
    ): Promise<{
      id: string;
      method: string;
      address: string;
      amountDue: string;
      orderId: string;
    }> => {
      const { order: o } = await order(alice, planId, `idem-${planId}-${method}`);
      const { invoice } = await runAs(alice, () => svc.createCryptoInvoice(o.id, method));
      return { ...invoice, address: invoice.addressIn };
    };

    it('grossUpCents: the buyer pays the provider share on top, rounded up to a cent', () => {
      expect(grossUpCents(1100, 0.01)).toBe(1112); // 11 / 0.99 = 11.1111…
      expect(grossUpCents(1600, 0.01)).toBe(1617);
      expect(grossUpCents(990, 0.01)).toBe(1000); // exact: no extra cent from float noise
      expect(grossUpCents(1100, 0.05)).toBe(1158);
    });

    it('invoice: price / 0.99 + network fee; one per order and network, a second network gets its own', async () => {
      const { order: o } = await order(alice, 'engine-monthly');
      const first = await runAs(alice, () => svc.createCryptoInvoice(o.id, 'trc20_usdt'));
      expect(first.created).toBe(true);
      expect(first.invoice).toMatchObject({
        orderId: o.id,
        method: 'trc20_usdt',
        amountDue: '11.13', // 11.12 + 1 cent fake network fee
        addressIn: fakeAddress(first.invoice.id),
      });
      const again = await runAs(alice, () => svc.createCryptoInvoice(o.id, 'trc20_usdt'));
      expect(again).toEqual({ invoice: first.invoice, created: false });
      const ton = await runAs(alice, () => svc.createCryptoInvoice(o.id, 'ton_usdt'));
      expect(ton.invoice.id).not.toBe(first.invoice.id);
      expect(store.cryptoInvoices.size).toBe(2);
    });

    it("invoice guards: unknown method, someone else's order, paid order, anonymous", async () => {
      const { order: o } = await order(alice);
      expect(await codeOf(runAs(alice, () => svc.createCryptoInvoice(o.id, 'erc20_usdt')))).toBe(
        'PAYMENT_METHOD_UNAVAILABLE',
      );
      expect(await codeOf(runAs(bob, () => svc.createCryptoInvoice(o.id, 'trc20_usdt')))).toBe(
        'NOT_FOUND',
      );
      expect(await codeOf(runAs(null, () => svc.createCryptoInvoice(o.id, 'trc20_usdt')))).toBe(
        'UNAUTHENTICATED',
      );
      await pay(o.id);
      expect(await codeOf(runAs(alice, () => svc.createCryptoInvoice(o.id, 'trc20_usdt')))).toBe(
        'ORDER_NOT_PAYABLE',
      );
      expect(store.cryptoInvoices.size).toBe(0);
    });

    it('two partial transactions add up: PARTIAL, then PAID with one key of the plan tier', async () => {
      const inv = await invoiceFor('ready-monthly'); // 16 / 0.99 = 16.17 + 0.01
      expect(inv.amountDue).toBe('16.18');
      expect(await callback(inv, 'tx-1', '10')).toBe('PARTIAL');
      expect(store.orders.get(inv.orderId)?.status).toBe('PENDING');
      expect(await callback(inv, 'tx-2', '6.18')).toBe('PAID');
      const licenses = [...store.licenses.values()].filter((l) => l.orderId === inv.orderId);
      expect(licenses).toHaveLength(1);
      expect(licenses[0]?.key).toMatch(/^OW-/);
    });

    it('98 % of the amount due is enough; less stays PARTIAL', async () => {
      const inv = await invoiceFor(); // 11.13 → threshold 10.9074
      expect(await callback(inv, 'tx-short', '10.90')).toBe('PARTIAL');
      expect(await callback(inv, 'tx-rest', '0.0074')).toBe('PAID');
    });

    it('a repeated callback is credited once; money after PAID is LATE (refund by hand)', async () => {
      const inv = await invoiceFor();
      expect(await callback(inv, 'tx-1', '11.13')).toBe('PAID');
      expect(await callback(inv, 'tx-1', '11.13')).toBe('DUPLICATE');
      expect(await callback(inv, 'tx-2', '11.13')).toBe('LATE');
      expect([...store.licenses.values()].filter((l) => l.orderId === inv.orderId)).toHaveLength(1);
    });

    it('forged signature → FORBIDDEN; pending → no credit; other coin or address → IGNORED', async () => {
      const inv = await invoiceFor();
      const forged = runAs(null, () =>
        svc.handleCryptoCallback({
          rawQuery: `invoice=${inv.id}`,
          signature: 'bad',
          keyId: undefined,
        }),
      );
      expect(await codeOf(forged)).toBe('FORBIDDEN');
      expect(await callback(inv, 'tx-p', '11.13', { pending: '1' })).toBe('PENDING');
      expect(await callback({ ...inv, method: 'bep20_usdt' }, 'tx-c', '11.13')).toBe('IGNORED');
      expect(await callback({ ...inv, address: 'FAKE-other' }, 'tx-a', '11.13')).toBe('IGNORED');
      expect(store.cryptoReceipts.size).toBe(0);
      expect(store.orders.get(inv.orderId)?.status).toBe('PENDING');
    });

    describe('card (a service chosen on our site, paid out in USDC on Polygon)', () => {
      const startCard = (
        user: AuthUser,
        orderId: string,
        provider = 'stripe',
      ): ReturnType<LicensesService['startCardPayment']> =>
        runAs(user, () => svc.startCardPayment(orderId, provider));
      const options = (
        user: AuthUser,
        orderId: string,
      ): ReturnType<LicensesService['cardOptions']> => runAs(user, () => svc.cardOptions(orderId));

      it('options: each service at its own price, cheapest first; one below its minimum is left out', async () => {
        expect(svc.cardAvailable()).toBe(true);
        const { order: o } = await order(alice, 'engine-monthly');
        // MoonPay is missing: $12.09 is below its $15 minimum.
        expect(await options(alice, o.id)).toEqual([
          { provider: 'stripe', name: 'Stripe', amount: '11.71' }, // 11 / (1 − 2 % − 4 %)
          { provider: 'applepay', name: 'Apple Pay', amount: '12.09' }, // 11 / (1 − 5 % − 4 %)
        ]);
        const { order: big } = await order(alice, 'ready-monthly', 'idem-big');
        expect((await options(alice, big.id)).map((x) => [x.provider, x.amount])).toEqual([
          ['stripe', '17.03'],
          ['applepay', '17.59'], // same price: by name
          ['moonpay', '17.59'],
        ]);
      });

      it('one card invoice per order: the same service → the same page; another service reprices it', async () => {
        const { order: o } = await order(alice, 'engine-monthly');
        const first = await startCard(alice, o.id);
        expect(first.created).toBe(true);
        expect(first.invoice).toMatchObject({
          orderId: o.id,
          method: 'card',
          amountDue: '11.71',
          addressIn: fakeAddress(first.invoice.id),
          status: 'AWAITING',
          secondsLeft: null, // no network fee in a card price: nothing to expire
        });
        expect(first.url).toContain(first.invoice.id);
        expect(first.url).toContain('provider=stripe');

        const again = await startCard(alice, o.id);
        expect([again.created, again.invoice.id, again.url]).toEqual([
          false,
          first.invoice.id,
          first.url,
        ]);
        const apple = await startCard(alice, o.id, 'applepay');
        expect([apple.created, apple.invoice.id, apple.invoice.amountDue]).toEqual([
          false,
          first.invoice.id,
          '12.09',
        ]);
        expect(apple.url).toContain('provider=applepay');
        expect(store.cryptoInvoices.size).toBe(1);
        const shown = await runAs(alice, () => svc.getOrder(o.id));
        expect(shown.crypto).toMatchObject({ id: first.invoice.id, method: 'card' });
      });

      it('a card invoice does not expire like a crypto quote', async () => {
        const { order: o } = await order(alice);
        const { invoice } = await startCard(alice, o.id);
        const dayLater = new Date(invoice.createdAt.getTime() + 86_400_000);
        expect(cryptoPaymentAt(invoice, dayLater)).toMatchObject({
          status: 'AWAITING',
          secondsLeft: null,
        });
      });

      it('paid at 80 % of the card total (after the service fee); less stays PARTIAL; a crypto coin is IGNORED', async () => {
        expect(CARD_MIN_PAID_RATIO).toBe(0.8);
        const { order: o } = await order(alice, 'engine-monthly');
        const { invoice } = await startCard(alice, o.id); // 11.71 → threshold 9.368
        const card = { id: invoice.id, address: invoice.addressIn };
        expect(await callback({ ...card, method: 'trc20_usdt' }, 'tx-0', '11.71')).toBe('IGNORED');
        expect(await callback({ ...card, method: 'polygon_usdc' }, 'tx-1', '9.36')).toBe('PARTIAL');
        expect(store.orders.get(o.id)?.status).toBe('PENDING');
        expect(await callback({ ...card, method: 'polygon_usdc' }, 'tx-2', '0.008')).toBe('PAID');
        expect(store.orders.get(o.id)?.status).toBe('PAID');

        const [letter] = purchases.outbox;
        expect(letter?.receipt.crypto).toEqual({
          method: 'card',
          amountDue: '11.71',
          received: '9.368',
        });
        expect(letter?.text).toContain('Paid: $11.71 by card');
        expect(letter?.text).toContain('Оплачено: $11.71 карткою');
      });

      it('guards: unknown service or one below its minimum, someone else, anonymous, already paid', async () => {
        const { order: o } = await order(alice);
        expect(await codeOf(startCard(alice, o.id, 'paypal'))).toBe('PAYMENT_METHOD_UNAVAILABLE');
        expect(await codeOf(startCard(alice, o.id, 'moonpay'))).toBe('PAYMENT_METHOD_UNAVAILABLE');
        expect(await codeOf(startCard(bob, o.id))).toBe('NOT_FOUND');
        expect(await codeOf(options(bob, o.id))).toBe('NOT_FOUND');
        expect(await codeOf(runAs(null, () => svc.startCardPayment(o.id, 'stripe')))).toBe(
          'UNAUTHENTICATED',
        );

        const { order: paid } = await order(alice, 'engine-monthly', 'idem-paid');
        await pay(paid.id);
        expect(await codeOf(startCard(alice, paid.id))).toBe('ORDER_NOT_PAYABLE');
        expect(await codeOf(options(alice, paid.id))).toBe('ORDER_NOT_PAYABLE');
        expect([...store.cryptoInvoices.values()].filter((i) => i.method === 'card')).toEqual([]);
      });

      it('money arrived on any invoice → no new card charge (crypto: the rest to the address; card: support)', async () => {
        const { order: o } = await order(alice);
        const { invoice } = await runAs(alice, () => svc.createCryptoInvoice(o.id, 'trc20_usdt'));
        expect(await callback({ ...invoice, address: invoice.addressIn }, 'tx-part', '5')).toBe(
          'PARTIAL',
        );
        expect(await codeOf(startCard(alice, o.id))).toBe('ORDER_PARTLY_PAID');

        const { order: c } = await order(alice, 'engine-monthly', 'idem-card');
        const started = await startCard(alice, c.id);
        const card = { id: started.invoice.id, address: started.invoice.addressIn };
        expect(await callback({ ...card, method: 'polygon_usdc' }, 'tx-c', '5')).toBe('PARTIAL');
        expect(await codeOf(startCard(alice, c.id, 'applepay'))).toBe('ORDER_PARTLY_PAID');
        expect(await codeOf(options(alice, c.id))).toBe('ORDER_PARTLY_PAID');
        expect(store.cryptoInvoices.get(started.invoice.id)?.amountDue).toBe('11.71');
      });
    });

    describe('purchase email', () => {
      it('crypto: one letter to the buyer with the key, the email it was bought for and what arrived', async () => {
        const inv = await invoiceFor('ready-monthly'); // 16.18
        expect(await callback(inv, 'tx-1', '10')).toBe('PARTIAL');
        expect(purchases.outbox).toHaveLength(0); // nothing before the order is paid
        expect(await callback(inv, 'tx-2', '6.18')).toBe('PAID');
        expect(await callback(inv, 'tx-2', '6.18')).toBe('DUPLICATE');
        expect(await callback(inv, 'tx-3', '1')).toBe('LATE');

        const email = store.users.get(alice.id)?.email ?? '';
        const key = [...store.licenses.values()].find((l) => l.orderId === inv.orderId)?.key ?? '';
        expect(purchases.outbox).toHaveLength(1);
        const [letter] = purchases.outbox;
        expect(letter?.to).toBe(email);
        expect(letter?.receipt).toMatchObject({
          orderId: inv.orderId,
          email,
          licenseKey: key,
          tier: 'READY_ENGINE',
          planName: 'Ready Engine',
          durationDays: 30,
          priceCents: 1600,
          crypto: { method: 'trc20_usdt', amountDue: '16.18', received: '16.18' },
        });
        for (const line of [
          `License key: ${key}`,
          `Bought for: ${email}`,
          `Ключ ліцензії: ${key}`,
          `Куплено на пошту: ${email}`,
          'Paid: 16.18 USDT, TRON (TRC-20)',
          'https://shop.test/licenses',
          'https://discord.gg/support',
        ]) {
          expect(letter?.text).toContain(line);
        }
      });

      it('webhook payment: the letter shows the plan price; a failed payment sends nothing', async () => {
        const { order: o } = await order(alice);
        await pay(o.id);
        expect(purchases.outbox.map((l) => l.receipt.crypto)).toEqual([null]);
        expect(purchases.outbox[0]?.text).toContain('Paid: $11');
        const { order: failed } = await order(alice, 'engine-monthly', 'idem-failed');
        await pay(failed.id, 'evt-failed', 'FAILED');
        expect(purchases.outbox).toHaveLength(1);
      });

      it('a mailer that fails does not undo the payment: the provider still gets PAID', async () => {
        svc = createLicensesService({
          cardProviderFeeRate: 0.04,
          repo: createMemoryLicensesRepository(store),
          webhookSecret: SECRET,
          payments: createFakePaymentProvider(SECRET),
          mailer: {
            sendPurchase: async () => {
              throw new Error('smtp down');
            },
          },
        });
        const inv = await invoiceFor();
        expect(await callback(inv, 'tx-1', '11.13')).toBe('PAID');
        expect(store.orders.get(inv.orderId)?.status).toBe('PAID');
      });
    });

    describe('invoice lifetime (30 minutes, clock injected)', () => {
      const T0 = new Date('2026-12-07T12:00:00Z');
      const at = (minutes: number, seconds = 0): Date =>
        new Date(T0.getTime() + minutes * 60_000 + seconds * 1000);
      let now: Date;
      let feeCents: number;

      beforeEach(() => {
        now = T0;
        feeCents = 1;
        svc = createLicensesService({
          cardProviderFeeRate: 0.04,
          repo: createMemoryLicensesRepository(store),
          webhookSecret: SECRET,
          mailer: purchases.mailer,
          // The fake provider with a network fee that moves, as the real estimate does.
          payments: {
            ...createFakePaymentProvider(SECRET),
            networkFeeCents: async () => feeCents,
          },
          now: () => now,
        });
      });

      const choose = (
        orderId: string,
        method = 'trc20_usdt',
      ): ReturnType<LicensesService['createCryptoInvoice']> =>
        runAs(alice, () => svc.createCryptoInvoice(orderId, method));
      const shown = async (orderId: string): Promise<CryptoPayment | null> =>
        (await runAs(alice, () => svc.getOrder(orderId))).crypto;

      it('offered for 30 minutes; after that EXPIRED, and the same network renews it: same address, fresh amount', async () => {
        const { order: o } = await order(alice);
        const { invoice } = await choose(o.id);
        expect(invoice).toMatchObject({
          status: 'AWAITING',
          secondsLeft: 1800,
          expiresAt: at(30),
          received: '0',
          remaining: '11.13',
        });

        now = at(29, 59);
        expect(await shown(o.id)).toMatchObject({
          id: invoice.id,
          status: 'AWAITING',
          secondsLeft: 1,
        });
        expect((await choose(o.id)).invoice.amountDue).toBe('11.13'); // still valid: not renewed

        now = at(30);
        expect(await shown(o.id)).toMatchObject({ status: 'EXPIRED', secondsLeft: 0 });

        feeCents = 5;
        const renewed = await choose(o.id);
        expect(renewed.created).toBe(false);
        expect(renewed.invoice).toMatchObject({
          id: invoice.id,
          addressIn: invoice.addressIn,
          amountDue: '11.17', // 11.12 + the new 5 cent fee
          status: 'AWAITING',
          secondsLeft: 1800,
          expiresAt: at(60),
        });
        expect(store.cryptoInvoices.size).toBe(1);
      });

      it('money that arrives after the 30 minutes is still credited: the address belongs to this order', async () => {
        const { order: o } = await order(alice);
        const { invoice } = await choose(o.id);
        now = at(45);
        expect(await shown(o.id)).toMatchObject({ status: 'EXPIRED' });
        const paid = await callback({ ...invoice, address: invoice.addressIn }, 'tx-late', '11.13');
        expect(paid).toBe('PAID');
        expect(await shown(o.id)).toBeNull(); // closed order: nothing to pay
      });

      it('short payment: PARTIAL with what is left, never expires, the network is locked, a top-up pays', async () => {
        const { order: o } = await order(alice);
        const { invoice } = await choose(o.id);
        const target = { ...invoice, address: invoice.addressIn };
        expect(await callback(target, 'tx-1', '9')).toBe('PARTIAL');

        now = at(120);
        expect(await shown(o.id)).toMatchObject({
          id: invoice.id,
          status: 'PARTIAL',
          received: '9',
          remaining: '2.13',
          secondsLeft: null,
        });
        expect(await codeOf(choose(o.id, 'ton_usdt'))).toBe('ORDER_PARTLY_PAID');
        feeCents = 50;
        expect((await choose(o.id)).invoice.amountDue).toBe('11.13'); // no renewal once funded
        expect(store.cryptoInvoices.size).toBe(1);

        expect(await callback(target, 'tx-2', '2.13')).toBe('PAID');
      });

      it('two unfunded networks: the order shows the one quoted last', async () => {
        const { order: o } = await order(alice);
        await choose(o.id, 'trc20_usdt');
        now = at(1);
        const ton = await choose(o.id, 'ton_usdt');
        expect((await shown(o.id))?.id).toBe(ton.invoice.id);
      });

      it('admin: extra money to refund — overpayment on the paying invoice, all of a second one', async () => {
        const { order: o } = await order(alice);
        const tron = (await choose(o.id, 'trc20_usdt')).invoice;
        const ton = (await choose(o.id, 'ton_usdt')).invoice;
        const pending = (await order(alice, 'engine-monthly', 'idem-other')).order;
        const open = (await choose(pending.id)).invoice;
        expect(await callback({ ...open, address: open.addressIn }, 'tx-open', '5')).toBe(
          'PARTIAL',
        );

        expect(await callback({ ...tron, address: tron.addressIn }, 'tx-a', '15')).toBe('PAID');
        expect(await callback({ ...ton, address: ton.addressIn }, 'tx-b', '11.13')).toBe('LATE');

        const extra = await runAs(admin, () =>
          svc.adminExtraPayments({ minExtra: '1', limit: 20, offset: 0 }),
        );
        expect(extra.map((e) => [e.method, e.extra, e.paidOrder, e.txids, e.ownerEmail])).toEqual(
          expect.arrayContaining([
            ['trc20_usdt', '3.87', true, ['tx-a'], store.users.get(alice.id)?.email],
            ['ton_usdt', '11.13', false, ['tx-b'], store.users.get(alice.id)?.email],
          ]),
        );
        expect(extra).toHaveLength(2); // the PENDING order's partial payment is not extra

        const big = await runAs(admin, () =>
          svc.adminExtraPayments({ minExtra: '5', limit: 20, offset: 0 }),
        );
        expect(big.map((e) => e.method)).toEqual(['ton_usdt']);
        expect(
          await codeOf(
            runAs(alice, () => svc.adminExtraPayments({ minExtra: '0', limit: 20, offset: 0 })),
          ),
        ).toBe('FORBIDDEN');
      });

      /** One paid order with an overpayment on TRON and a second payment on TON, one open order. */
      const paidTwice = async (): Promise<{
        orderId: string;
        tron: CryptoPayment;
        ton: CryptoPayment;
        open: CryptoPayment;
      }> => {
        const { order: o } = await order(alice);
        const tron = (await choose(o.id, 'trc20_usdt')).invoice;
        const ton = (await choose(o.id, 'ton_usdt')).invoice;
        const open = (await choose((await order(alice, 'engine-monthly', 'idem-open')).order.id))
          .invoice;
        await callback({ ...open, address: open.addressIn }, 'tx-open', '5');
        await callback({ ...tron, address: tron.addressIn }, 'tx-a', '15');
        await callback({ ...ton, address: ton.addressIn }, 'tx-b', '11.13');
        return { orderId: o.id, tron, ton, open };
      };
      const mark = (
        invoiceId: string,
        amount: string | null = null,
        note: string | null = null,
      ): ReturnType<LicensesService['adminMarkRefunded']> =>
        runAs(admin, () => svc.adminMarkRefunded({ invoiceId, amount, note }));
      const extraList = (): ReturnType<LicensesService['adminExtraPayments']> =>
        runAs(admin, () => svc.adminExtraPayments({ minExtra: '0.01', limit: 20, offset: 0 }));

      it('admin marks refunds: all or part; later money shows up again; the limits hold', async () => {
        const { tron, ton, open } = await paidTwice();

        expect(await mark(tron.id, null, 'refund tx 0xabc')).toEqual({
          invoiceId: tron.id,
          refunded: '3.87',
          remaining: '0',
        });
        expect(await mark(ton.id, '5')).toMatchObject({ refunded: '5', remaining: '6.13' });
        expect((await extraList()).map((e) => [e.method, e.extra, e.refunded])).toEqual([
          ['ton_usdt', '6.13', '5'],
        ]);

        expect(await codeOf(mark(ton.id, '7'))).toBe('REFUND_NOT_ALLOWED'); // more than is left
        expect(await codeOf(mark(tron.id))).toBe('REFUND_NOT_ALLOWED'); // nothing left
        expect(await codeOf(mark(open.id))).toBe('REFUND_NOT_ALLOWED'); // order still open
        expect(await codeOf(mark(randomUUID()))).toBe('NOT_FOUND');
        expect(
          await codeOf(
            runAs(alice, () =>
              svc.adminMarkRefunded({ invoiceId: ton.id, amount: null, note: null }),
            ),
          ),
        ).toBe('FORBIDDEN');

        // money that arrives after a refund is extra again
        await callback({ ...tron, address: tron.addressIn }, 'tx-c', '2');
        expect((await extraList()).find((e) => e.method === 'trc20_usdt')).toMatchObject({
          extra: '2',
          refunded: '3.87',
        });
      });

      it('admin orders: search by email, key and status; one order with license, invoices and transactions', async () => {
        const { orderId, tron, ton, open } = await paidTwice();
        await mark(ton.id, null, 'sent back');
        const email = store.users.get(alice.id)?.email ?? '';
        const key = [...store.licenses.values()].find((l) => l.orderId === orderId)?.key ?? '';

        const byKey = await runAs(admin, () =>
          svc.adminOrders({ licenseKey: key, limit: 20, offset: 0 }),
        );
        expect(byKey.map((o) => [o.id, o.ownerEmail, o.cryptoReceived])).toEqual([
          [orderId, email, '26.13'],
        ]);
        const pendingByEmail = await runAs(admin, () =>
          svc.adminOrders({ email: email.slice(0, 6), status: 'PENDING', limit: 20, offset: 0 }),
        );
        expect(pendingByEmail.map((o) => o.id)).toEqual([open.orderId]);

        const details = await runAs(admin, () => svc.adminOrder(orderId));
        expect(details.license?.key).toBe(key);
        expect(
          details.invoices
            .map((i) => [i.method, i.status, i.received, i.refundedCoin, i.refundNote])
            .sort(),
        ).toEqual([
          ['ton_usdt', 'EXTRA', '11.13', '11.13', 'sent back'],
          ['trc20_usdt', 'PAID', '15', null, null],
        ]);
        expect(details.invoices.find((i) => i.id === tron.id)?.receipts.map((r) => r.txid)).toEqual(
          ['tx-a'],
        );
        expect(await codeOf(runAs(admin, () => svc.adminOrder(randomUUID())))).toBe('NOT_FOUND');
        expect(await codeOf(runAs(alice, () => svc.adminOrder(orderId)))).toBe('FORBIDDEN');
      });
    });
  });

  it('the development webhook is off without the fake provider (webhookSecret null): FORBIDDEN, order stays', async () => {
    svc = createLicensesService({
      cardProviderFeeRate: 0.04,
      repo: createMemoryLicensesRepository(store),
      webhookSecret: null,
      mailer: purchases.mailer,
      payments: createDisabledPaymentProvider(),
    });
    const { order: o } = await order(alice);
    expect(await codeOf(pay(o.id))).toBe('FORBIDDEN');
    expect(store.orders.get(o.id)?.status).toBe('PENDING');
  });

  describe('payments switched off (PAYMENTS_PROVIDER=none)', () => {
    beforeEach(() => {
      svc = createLicensesService({
        cardProviderFeeRate: 0.04,
        repo: createMemoryLicensesRepository(store),
        webhookSecret: SECRET,
        mailer: purchases.mailer,
        payments: createDisabledPaymentProvider(),
      });
    });

    it('offers no network, creates no invoice, credits no callback', async () => {
      expect(svc.cryptoMethods()).toEqual([]);
      expect(svc.cardAvailable()).toBe(false);
      const { order: o } = await order(alice);
      expect(await codeOf(runAs(alice, () => svc.startCardPayment(o.id, 'stripe')))).toBe(
        'PAYMENT_METHOD_UNAVAILABLE',
      );
      expect(await codeOf(runAs(alice, () => svc.cardOptions(o.id)))).toBe(
        'PAYMENT_METHOD_UNAVAILABLE',
      );
      expect(await codeOf(runAs(alice, () => svc.createCryptoInvoice(o.id, 'trc20_usdt')))).toBe(
        'PAYMENT_METHOD_UNAVAILABLE',
      );
      const params = `invoice=${o.id}&coin=trc20_usdt&txid_in=tx&address_in=a&value_coin=99`;
      expect(
        await codeOf(
          runAs(null, () =>
            svc.handleCryptoCallback({
              rawQuery: params,
              signature: signFakeCallback(SECRET, params),
              keyId: undefined,
            }),
          ),
        ),
      ).toBe('FORBIDDEN');
      expect(store.cryptoInvoices.size).toBe(0);
      expect(store.orders.get(o.id)?.status).toBe('PENDING');
    });
  });
});
