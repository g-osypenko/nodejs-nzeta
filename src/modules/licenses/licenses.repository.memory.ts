import { randomUUID } from 'node:crypto';
import type { MemoryStore } from '../../shared/db/memory-store.js';
import type {
  CryptoInvoiceRow,
  LicenseRow,
  LicenseTier,
  OrderRow,
  PlanRow,
} from '../../shared/db/rows.js';
import { fromMicros, normalizeDecimal, toMicros } from '../../shared/money.js';
import { AppError, notFound } from '../../shared/errors.js';
import {
  refundAmount,
  type AdminOrderRow,
  type CryptoInvoiceView,
  type ExtraPayment,
  type LicensesRepository,
} from './licenses.repository.js';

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
  const receiptsOf = (invoiceId: string): { txid: string; valueCoin: string; receivedAt: Date }[] =>
    [...store.cryptoReceipts.values()]
      .filter((r) => r.invoiceId === invoiceId)
      .sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime() || compare(a.txid, b.txid));
  const receivedMicros = (invoiceId: string): bigint =>
    receiptsOf(invoiceId).reduce((total, r) => total + toMicros(r.valueCoin), 0n);
  const viewOf = (invoice: CryptoInvoiceRow): CryptoInvoiceView => ({
    ...invoice,
    received: fromMicros(receivedMicros(invoice.id)),
  });

  const adminOrderOf = (order: OrderRow): AdminOrderRow => {
    const invoiceIds = [...store.cryptoInvoices.values()]
      .filter((i) => i.orderId === order.id)
      .map((i) => i.id);
    return {
      ...order,
      ownerEmail: store.users.get(order.userId)?.email ?? '',
      licenseKey: [...store.licenses.values()].find((l) => l.orderId === order.id)?.key ?? null,
      cryptoReceived: fromMicros(invoiceIds.reduce((sum, id) => sum + receivedMicros(id), 0n)),
    };
  };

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

    async listCryptoInvoices(orderId) {
      return [...store.cryptoInvoices.values()]
        .filter((i) => i.orderId === orderId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || compare(a.id, b.id))
        .map(viewOf);
    },

    async findCryptoInvoiceById(id) {
      return store.cryptoInvoices.get(id) ?? null;
    },

    async createCryptoInvoice(invoice) {
      // Same FK and UNIQUE (order_id, method) as migrations/004.
      if (!store.orders.has(invoice.orderId)) throw notFound('Order');
      const existing = [...store.cryptoInvoices.values()].find(
        (i) => i.orderId === invoice.orderId && i.method === invoice.method,
      );
      if (existing) return viewOf(existing);
      const row: CryptoInvoiceRow = {
        ...invoice,
        amountDue: normalizeDecimal(invoice.amountDue),
        createdAt: new Date(),
        paidAt: null,
        refundedCoin: null,
        refundedAt: null,
        refundNote: null,
      };
      store.cryptoInvoices.set(row.id, row);
      return viewOf(row);
    },

    async renewCryptoInvoice({ id, amountDue, expiresAt }) {
      const invoice = store.cryptoInvoices.get(id);
      if (!invoice) throw notFound('Invoice');
      if (receiptsOf(id).length > 0) return viewOf(invoice);
      const renewed = { ...invoice, amountDue: normalizeDecimal(amountDue), expiresAt };
      store.cryptoInvoices.set(id, renewed);
      return viewOf(renewed);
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

      const received = receivedMicros(invoiceId);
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
      store.cryptoInvoices.set(invoiceId, { ...invoice, paidAt: new Date() });
      return { kind: 'PAID', licenseKey: license.key };
    },

    async findLicenseOwnerEmail(licenseId) {
      const license = store.licenses.get(licenseId);
      if (!license || license.userId === null) return null;
      return store.users.get(license.userId)?.email ?? null;
    },

    async findPurchaseReceipt(orderId) {
      const order = store.orders.get(orderId);
      if (!order || order.status !== 'PAID' || order.paidAt === null) return null;
      const user = store.users.get(order.userId);
      const plan = store.plans.get(order.planId);
      const license = [...store.licenses.values()].find((l) => l.orderId === orderId);
      if (!user || !plan || !license) return null;
      const paying = [...store.cryptoInvoices.values()].find(
        (i) => i.orderId === orderId && i.paidAt !== null,
      );
      return {
        orderId,
        email: user.email,
        licenseKey: license.key,
        tier: license.tier,
        planId: plan.id,
        planName: plan.name,
        durationDays: license.durationDays,
        priceCents: order.amountCents,
        paidAt: order.paidAt,
        crypto: paying
          ? {
              method: paying.method,
              amountDue: paying.amountDue,
              received: fromMicros(receivedMicros(paying.id)),
            }
          : null,
      };
    },

    async listExtraPayments({ minExtra, limit, offset }) {
      const min = toMicros(minExtra);
      const rows: ExtraPayment[] = [];
      for (const invoice of store.cryptoInvoices.values()) {
        const order = store.orders.get(invoice.orderId);
        const receipts = receiptsOf(invoice.id);
        const last = receipts.at(-1);
        if (!order || order.status === 'PENDING' || !last) continue;
        const received = receivedMicros(invoice.id);
        const refunded = toMicros(invoice.refundedCoin ?? '0');
        const extra = received - (invoice.paidAt ? toMicros(invoice.amountDue) : 0n) - refunded;
        if (extra < min) continue;
        rows.push({
          invoiceId: invoice.id,
          orderId: order.id,
          orderStatus: order.status,
          ownerEmail: store.users.get(order.userId)?.email ?? '',
          method: invoice.method,
          addressIn: invoice.addressIn,
          amountDue: invoice.amountDue,
          received: fromMicros(received),
          extra: fromMicros(extra),
          refunded: fromMicros(refunded),
          paidOrder: invoice.paidAt !== null,
          txids: receipts.map((r) => r.txid),
          lastReceivedAt: last.receivedAt,
        });
      }
      return rows
        .sort(
          (a, b) =>
            b.lastReceivedAt.getTime() - a.lastReceivedAt.getTime() ||
            compare(a.invoiceId, b.invoiceId),
        )
        .slice(offset, offset + limit);
    },

    async listAdminOrders({ email, licenseKey, status, limit, offset }) {
      return [...store.orders.values()]
        .map(adminOrderOf)
        .filter((o) => status === undefined || o.status === status)
        .filter((o) => email === undefined || o.ownerEmail.includes(email))
        .filter((o) => licenseKey === undefined || o.licenseKey === licenseKey)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || compare(a.id, b.id))
        .slice(offset, offset + limit);
    },

    async findAdminOrder(id) {
      const order = store.orders.get(id);
      if (!order) return null;
      const invoices = await repository.listCryptoInvoices(id);
      return {
        ...adminOrderOf(order),
        license: [...store.licenses.values()].find((l) => l.orderId === id) ?? null,
        invoices: invoices.map((i) => ({
          ...i,
          receipts: receiptsOf(i.id).map((r) => ({
            txid: r.txid,
            valueCoin: r.valueCoin,
            receivedAt: r.receivedAt,
          })),
        })),
      };
    },

    async markRefunded({ invoiceId, amount, note }) {
      const invoice = store.cryptoInvoices.get(invoiceId);
      if (!invoice) throw notFound('Invoice');
      const order = store.orders.get(invoice.orderId);
      if (!order) throw notFound('Order');
      const refunded = toMicros(invoice.refundedCoin ?? '0');
      const extra =
        receivedMicros(invoiceId) - (invoice.paidAt ? toMicros(invoice.amountDue) : 0n) - refunded;
      const marked = refundAmount(order.status, extra, amount);
      store.cryptoInvoices.set(invoiceId, {
        ...invoice,
        refundedCoin: fromMicros(refunded + marked),
        refundedAt: new Date(),
        refundNote: note ?? invoice.refundNote,
      });
      return {
        invoiceId,
        refunded: fromMicros(refunded + marked),
        remaining: fromMicros(extra - marked),
      };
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

    async issueLicenses({ count, tier, durationDays, generateKey }) {
      return Array.from({ length: count }, () =>
        insertLicense(null, null, tier, durationDays, generateKey),
      );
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
