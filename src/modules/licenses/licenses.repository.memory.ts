import { randomUUID } from 'node:crypto';
import type { MemoryStore } from '../../shared/db/memory-store.js';
import type { LicenseRow, LicenseTier, OrderRow, PlanRow } from '../../shared/db/rows.js';
import { fromMicros, normalizeDecimal, toMicros } from '../../shared/money.js';
import { AppError, notFound } from '../../shared/errors.js';
import type { LicensesRepository } from './licenses.repository.js';

const compare = (x: string | number, y: string | number): number => (x < y ? -1 : x > y ? 1 : 0);

/** Same order as the Postgres query: subscriptions first, then tier, term, id. */
function shopOrder(a: PlanRow, b: PlanRow): number {
  return (
    compare(Number(a.kind === 'LIFETIME'), Number(b.kind === 'LIFETIME')) ||
    compare(a.tier, b.tier) ||
    compare(a.durationDays ?? Number.MAX_SAFE_INTEGER, b.durationDays ?? Number.MAX_SAFE_INTEGER) ||
    compare(a.id, b.id)
  );
}

export function createMemoryLicensesRepository(store: MemoryStore): LicensesRepository {
  const keyExists = (key: string): boolean =>
    [...store.licenses.values()].some((l) => l.key === key);

  const insertLicense = (
    userId: string | null,
    orderId: string | null,
    tier: LicenseTier,
    durationDays: number,
    generateKey: (tier: LicenseTier) => string,
  ): LicenseRow => {
    let key = generateKey(tier);
    while (keyExists(key)) key = generateKey(tier);
    const row: LicenseRow = {
      id: randomUUID(),
      key,
      hwid: null,
      status: 'UNACTIVATED',
      userId,
      orderId,
      tier,
      durationDays,
      activatedAt: null,
      expiresAt: null,
      createdAt: new Date(),
    };
    store.licenses.set(row.id, row);
    return row;
  };

  const update = (id: string, patch: Partial<LicenseRow>): LicenseRow | null => {
    const row = store.licenses.get(id);
    if (!row) return null;
    const next = { ...row, ...patch };
    store.licenses.set(id, next);
    return next;
  };

  const repository: LicensesRepository = {
    async listPlans() {
      return [...store.plans.values()].filter((p) => p.status !== 'RETIRED').sort(shopOrder);
    },

    async findPlan(id) {
      return store.plans.get(id) ?? null;
    },

    async createOrder(input) {
      const existing = [...store.orders.values()].find(
        (o) => o.userId === input.userId && o.idempotencyKey === input.idempotencyKey,
      );
      if (existing) return { order: existing, created: false };
      const order: OrderRow = {
        id: randomUUID(),
        status: 'PENDING',
        createdAt: new Date(),
        paidAt: null,
        ...input,
      };
      store.orders.set(order.id, order);
      return { order, created: true };
    },

    async findOrder(id) {
      const order = store.orders.get(id);
      if (!order) return null;
      const license = [...store.licenses.values()].find((l) => l.orderId === id);
      return { ...order, licenseKey: license?.key ?? null };
    },

    async applyPayment({ eventId, orderId, result, generateKey }) {
      if (store.paymentEvents.has(eventId)) return { kind: 'DUPLICATE' };
      const order = store.orders.get(orderId);
      if (!order) throw notFound('Order');
      if (order.status !== 'PENDING') {
        throw new AppError('ORDER_NOT_PAYABLE', `Order is already ${order.status}`);
      }
      const plan = store.plans.get(order.planId);
      if (!plan) throw notFound('Plan');

      store.paymentEvents.set(eventId, { eventId, orderId, result, receivedAt: new Date() });
      if (result === 'FAILED') {
        store.orders.set(orderId, { ...order, status: 'FAILED' });
        return { kind: 'FAILED' };
      }
      if (plan.durationDays === null) {
        throw new Error(`plan ${plan.id} has no term: lifetime licenses are not issued yet`);
      }
      const license = insertLicense(
        order.userId,
        order.id,
        plan.tier,
        plan.durationDays,
        generateKey,
      );
      store.orders.set(orderId, { ...order, status: 'PAID', paidAt: new Date() });
      return { kind: 'PAID', licenseKey: license.key };
    },

    async findCryptoInvoice(orderId, method) {
      return (
        [...store.cryptoInvoices.values()].find(
          (i) => i.orderId === orderId && i.method === method,
        ) ?? null
      );
    },

    async findCryptoInvoiceById(id) {
      return store.cryptoInvoices.get(id) ?? null;
    },

    async createCryptoInvoice(invoice) {
      // Same FK and UNIQUE (order_id, method) as migrations/004.
      if (!store.orders.has(invoice.orderId)) throw notFound('Order');
      const existing = await repository.findCryptoInvoice(invoice.orderId, invoice.method);
      if (existing) return existing;
      const row = {
        ...invoice,
        amountDue: normalizeDecimal(invoice.amountDue),
        createdAt: new Date(),
      };
      store.cryptoInvoices.set(row.id, row);
      return row;
    },

    async recordCryptoReceipt({ invoiceId, txid, valueCoin, minPaidRatio, generateKey }) {
      const invoice = store.cryptoInvoices.get(invoiceId);
      if (!invoice) throw notFound('Invoice');
      const order = store.orders.get(invoice.orderId);
      if (!order) throw notFound('Order');
      const receiptKey = `${invoiceId}:${txid}`;
      if (store.cryptoReceipts.has(receiptKey)) return { kind: 'DUPLICATE' };
      store.cryptoReceipts.set(receiptKey, {
        invoiceId,
        txid,
        valueCoin: normalizeDecimal(valueCoin),
        receivedAt: new Date(),
      });
      if (order.status !== 'PENDING') return { kind: 'LATE', orderStatus: order.status };

      const received = [...store.cryptoReceipts.values()]
        .filter((r) => r.invoiceId === invoiceId)
        .reduce((total, r) => total + toMicros(r.valueCoin), 0n);
      // amountDue × ratio in micro-units; the ratio has at most 6 decimals, like numeric(20,6).
      const ratioMicros = BigInt(Math.round(minPaidRatio * 1_000_000));
      const needed = (toMicros(invoice.amountDue) * ratioMicros) / 1_000_000n;
      if (received < needed) {
        return { kind: 'PARTIAL', received: fromMicros(received), due: invoice.amountDue };
      }
      const plan = store.plans.get(order.planId);
      if (!plan) throw notFound('Plan');
      if (plan.durationDays === null) {
        throw new Error(`plan ${plan.id} has no term: lifetime licenses are not issued yet`);
      }
      store.paymentEvents.set(`crypto:${receiptKey}`, {
        eventId: `crypto:${receiptKey}`,
        orderId: order.id,
        result: 'SUCCEEDED',
        receivedAt: new Date(),
      });
      const license = insertLicense(
        order.userId,
        order.id,
        plan.tier,
        plan.durationDays,
        generateKey,
      );
      store.orders.set(order.id, { ...order, status: 'PAID', paidAt: new Date() });
      return { kind: 'PAID', licenseKey: license.key };
    },

    async listUserLicenses(userId) {
      return [...store.licenses.values()]
        .filter((l) => l.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },

    async listLicenses({ status, email, limit, offset }) {
      return [...store.licenses.values()]
        .map((l) => ({
          ...l,
          ownerEmail: l.userId ? (store.users.get(l.userId)?.email ?? null) : null,
        }))
        .filter((l) => status === undefined || l.status === status)
        .filter((l) => email === undefined || (l.ownerEmail?.includes(email) ?? false))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(offset, offset + limit);
    },

    async listUsers({ email, limit, offset }) {
      const counts = new Map<string, number>();
      for (const l of store.licenses.values()) {
        if (l.userId !== null) counts.set(l.userId, (counts.get(l.userId) ?? 0) + 1);
      }
      return [...store.users.values()]
        .filter((u) => email === undefined || u.email.includes(email))
        .sort(
          (a, b) =>
            b.createdAt.getTime() - a.createdAt.getTime() ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
        .slice(offset, offset + limit)
        .map((u) => ({
          id: u.id,
          email: u.email,
          role: u.role,
          createdAt: u.createdAt,
          licenseCount: counts.get(u.id) ?? 0,
        }));
    },

    async issueLicense({ userId, tier, durationDays, generateKey }) {
      // Same FK invariant as licenses.user_id REFERENCES users (spec.md §4.10).
      if (userId !== null && !store.users.has(userId)) throw notFound('User');
      return insertLicense(userId, null, tier, durationDays, generateKey);
    },

    async banLicense(id) {
      return update(id, { status: 'BANNED' });
    },

    async resetHwid(id) {
      return update(id, { hwid: null });
    },
  };
  return repository;
}
