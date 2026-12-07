import type { Fragment, TransactionSql } from 'postgres';
import type { Db } from '../../shared/db/client.js';
import { withRetry } from '../../shared/db/retry.js';
import type {
  CryptoInvoiceRow,
  LicenseRow,
  LicenseTier,
  ReadyModel,
  OrderRow,
  PlanRow,
} from '../../shared/db/rows.js';
import { AppError, notFound } from '../../shared/errors.js';
import { fromMicros, normalizeDecimal, toMicros } from '../../shared/money.js';
import {
  refundAmount,
  type AdminInvoiceView,
  type AdminOrderDetails,
  type AdminOrderRow,
  type CryptoInvoiceView,
  type ExtraPayment,
  type LicensesRepository,
  type LicenseWithOwner,
  type OrderWithLicense,
  type PurchaseReceipt,
  type UserWithLicenseCount,
} from './licenses.repository.js';

const MAX_KEY_ATTEMPTS = 5;

/** An order locked for payment, with what its plan gives. */
type PayableOrder = OrderRow & { durationDays: number | null; tier: LicenseTier };

/** A receipt inside jsonb_agg: numbers as text, the time as an ISO string. */
interface RawReceipt {
  txid: string;
  valueCoin: string;
  receivedAt: string;
}

/** numeric(20,6) comes back as "11.130000"; both data sources answer "11.13". */
const invoiceOut = (row: CryptoInvoiceRow): CryptoInvoiceRow => ({
  ...row,
  amountDue: normalizeDecimal(row.amountDue),
  refundedCoin: row.refundedCoin === null ? null : normalizeDecimal(row.refundedCoin),
});
const viewOut = (row: CryptoInvoiceView): CryptoInvoiceView => ({
  ...invoiceOut(row),
  received: normalizeDecimal(row.received),
});

export function createPostgresLicensesRepository(sql: Db): LicensesRepository {
  /**
   * Inserts a license with a fresh random key. A key collision (unique violation) must not abort
   * the surrounding transaction, so it is resolved with ON CONFLICT + regeneration, not try/catch.
   */
  async function insertLicense(
    tx: TransactionSql,
    userId: string | null,
    orderId: string | null,
    tier: LicenseTier,
    model: ReadyModel | null,
    durationDays: number,
    generateKey: (tier: LicenseTier, model: ReadyModel | null) => string,
  ): Promise<LicenseRow> {
    for (let attempt = 1; attempt <= MAX_KEY_ATTEMPTS; attempt += 1) {
      const [row] = await tx<LicenseRow[]>`
        INSERT INTO licenses (key, user_id, order_id, tier, model, duration_days)
        VALUES (${generateKey(tier, model)}, ${userId}, ${orderId}, ${tier}, ${model},
                ${durationDays})
        ON CONFLICT (key) DO NOTHING
        RETURNING *`;
      if (row) return row;
    }
    throw new Error(`could not generate a unique license key in ${MAX_KEY_ATTEMPTS} attempts`);
  }

  /** Closes a locked PENDING order and issues its one license; returns the key. */
  async function payOrder(
    tx: TransactionSql,
    order: PayableOrder,
    generateKey: (tier: LicenseTier, model: ReadyModel | null) => string,
  ): Promise<string> {
    if (order.durationDays === null) {
      // createOrder only accepts ON_SALE plans, and a lifetime plan is not sold yet.
      throw new Error(`plan ${order.planId} has no term: lifetime licenses are not issued yet`);
    }
    await tx`UPDATE orders SET status = 'PAID', paid_at = now() WHERE id = ${order.id}`;
    const license = await insertLicense(
      tx,
      order.userId,
      order.id,
      order.tier,
      order.model,
      order.durationDays,
      generateKey,
    );
    return license.key;
  }

  /** Invoices matching `where` with the sum of their receipts, newest first (one query). */
  async function selectViews(
    db: Db | TransactionSql,
    where: Fragment,
  ): Promise<CryptoInvoiceView[]> {
    const rows = await db<CryptoInvoiceView[]>`
      SELECT i.*, coalesce(r.received, 0)::text AS received
      FROM crypto_invoices i
      LEFT JOIN LATERAL (
        SELECT sum(value_coin) AS received FROM crypto_receipts WHERE invoice_id = i.id
      ) r ON true
      WHERE ${where}
      ORDER BY i.created_at DESC, i.id`;
    return rows.map(viewOut);
  }

  /** Admin order list read model: conditions are ANDed; one query. */
  async function adminOrders(
    where: Fragment[],
    limit: number,
    offset: number,
  ): Promise<AdminOrderRow[]> {
    const condition = where.reduce((all, part) => sql`${all} AND ${part}`);
    const rows = await sql<AdminOrderRow[]>`
      SELECT o.*, u.email AS owner_email, l.key AS license_key,
             coalesce((
               SELECT sum(r.value_coin)
               FROM crypto_receipts r JOIN crypto_invoices i ON i.id = r.invoice_id
               WHERE i.order_id = o.id
             ), 0)::text AS crypto_received
      FROM orders o
      JOIN users u ON u.id = o.user_id
      LEFT JOIN licenses l ON l.order_id = o.id
      WHERE ${condition}
      ORDER BY o.created_at DESC, o.id
      LIMIT ${limit} OFFSET ${offset}`;
    return rows.map((row) => ({ ...row, cryptoReceived: normalizeDecimal(row.cryptoReceived) }));
  }

  const repository: LicensesRepository = {
    async listPlans() {
      return sql<PlanRow[]>`
        SELECT * FROM plans
        WHERE status <> 'RETIRED'
        ORDER BY kind = 'LIFETIME', tier, duration_days, id`;
    },

    async findPlan(id) {
      const [row] = await sql<PlanRow[]>`SELECT * FROM plans WHERE id = ${id}`;
      return row ?? null;
    },

    createOrder(order) {
      return withRetry('createOrder', async () => {
        const [inserted] = await sql<OrderRow[]>`
          INSERT INTO orders (user_id, plan_id, amount_cents, idempotency_key, process_id, model)
          VALUES (${order.userId}, ${order.planId}, ${order.amountCents},
                  ${order.idempotencyKey}, ${order.processId}, ${order.model})
          ON CONFLICT (user_id, idempotency_key) DO NOTHING
          RETURNING *`;
        if (inserted) return { order: inserted, created: true };
        // Replay: the conflicting row is committed (ON CONFLICT waited for it), read it back.
        const [existing] = await sql<OrderRow[]>`
          SELECT * FROM orders
          WHERE user_id = ${order.userId} AND idempotency_key = ${order.idempotencyKey}`;
        if (!existing) throw new Error('idempotent order vanished after conflict');
        return { order: existing, created: false };
      });
    },

    async findOrder(id) {
      const [row] = await sql<OrderWithLicense[]>`
        SELECT o.*, l.key AS license_key
        FROM orders o LEFT JOIN licenses l ON l.order_id = o.id
        WHERE o.id = ${id}`;
      return row ?? null;
    },

    applyPayment({ eventId, orderId, result, generateKey }) {
      // Whole transaction is idempotent (event_id PK, order row lock, one license per order),
      // so re-running it after a transient failure is safe.
      return withRetry('applyPayment', () =>
        sql.begin(async (tx) => {
          const [order] = await tx<PayableOrder[]>`
            SELECT o.*, p.duration_days, p.tier
            FROM orders o JOIN plans p ON p.id = o.plan_id
            WHERE o.id = ${orderId}
            FOR UPDATE OF o`;
          if (!order) throw notFound('Order');

          const [event] = await tx`
            INSERT INTO payment_events (event_id, order_id, result)
            VALUES (${eventId}, ${orderId}, ${result})
            ON CONFLICT (event_id) DO NOTHING
            RETURNING event_id`;
          if (!event) return { kind: 'DUPLICATE' as const };

          if (order.status !== 'PENDING') {
            throw new AppError('ORDER_NOT_PAYABLE', `Order is already ${order.status}`); // rollback
          }
          if (result === 'FAILED') {
            await tx`UPDATE orders SET status = 'FAILED' WHERE id = ${orderId}`;
            return { kind: 'FAILED' as const };
          }
          return { kind: 'PAID' as const, licenseKey: await payOrder(tx, order, generateKey) };
        }),
      );
    },

    async listCryptoInvoices(orderId) {
      return selectViews(sql, sql`i.order_id = ${orderId}`);
    },

    async findCryptoInvoiceById(id) {
      const [row] = await sql<CryptoInvoiceRow[]>`SELECT * FROM crypto_invoices WHERE id = ${id}`;
      return row ? invoiceOut(row) : null;
    },

    async createCryptoInvoice(invoice) {
      return sql.begin(async (tx) => {
        // FK check up front instead of 23503 reaching the client as 500 (spec.md §4.10).
        const [order] = await tx`SELECT 1 FROM orders WHERE id = ${invoice.orderId} FOR KEY SHARE`;
        if (!order) throw notFound('Order');
        const [inserted] = await tx<CryptoInvoiceRow[]>`
          INSERT INTO crypto_invoices
            (id, order_id, method, amount_due, address_in, ipn_token, expires_at)
          VALUES (${invoice.id}, ${invoice.orderId}, ${invoice.method}, ${invoice.amountDue},
                  ${invoice.addressIn}, ${invoice.ipnToken}, ${invoice.expiresAt})
          ON CONFLICT (order_id, method) DO NOTHING
          RETURNING *`;
        if (inserted) return { ...invoiceOut(inserted), received: '0' };
        const [existing] = await selectViews(
          tx,
          sql`i.order_id = ${invoice.orderId} AND i.method = ${invoice.method}`,
        );
        if (!existing) throw new Error('crypto invoice vanished after conflict');
        return existing;
      });
    },

    async renewCryptoInvoice({ id, amountDue, expiresAt }) {
      return sql.begin(async (tx) => {
        // Same lock as recordCryptoReceipt: a receipt and a renewal of one order never interleave.
        const [order] = await tx`
          SELECT o.id FROM crypto_invoices i JOIN orders o ON o.id = i.order_id
          WHERE i.id = ${id}
          FOR UPDATE OF o`;
        if (!order) throw notFound('Invoice');
        await tx`
          UPDATE crypto_invoices SET amount_due = ${amountDue}, expires_at = ${expiresAt}
          WHERE id = ${id}
            AND NOT EXISTS (SELECT 1 FROM crypto_receipts WHERE invoice_id = ${id})`;
        const [view] = await selectViews(tx, sql`i.id = ${id}`);
        if (!view) throw notFound('Invoice');
        return view;
      });
    },

    recordCryptoReceipt({ invoiceId, txid, valueCoin, minPaidRatio, generateKey }) {
      // Idempotent as a whole (receipt PK, order row lock), so a retry after a transient error is safe.
      return withRetry('recordCryptoReceipt', () =>
        sql.begin(async (tx) => {
          const [order] = await tx<(PayableOrder & { amountDue: string })[]>`
            SELECT o.*, p.duration_days, p.tier, i.amount_due
            FROM crypto_invoices i
            JOIN orders o ON o.id = i.order_id
            JOIN plans p ON p.id = o.plan_id
            WHERE i.id = ${invoiceId}
            FOR UPDATE OF o`;
          if (!order) throw notFound('Invoice');

          const [receipt] = await tx`
            INSERT INTO crypto_receipts (invoice_id, txid, value_coin)
            VALUES (${invoiceId}, ${txid}, ${valueCoin})
            ON CONFLICT (invoice_id, txid) DO NOTHING
            RETURNING txid`;
          if (!receipt) return { kind: 'DUPLICATE' as const };
          if (order.status !== 'PENDING') {
            return { kind: 'LATE' as const, orderStatus: order.status };
          }

          const [sum] = await tx<{ received: string; covered: boolean }[]>`
            SELECT coalesce(sum(value_coin), 0)::text AS received,
                   coalesce(sum(value_coin), 0) >= ${order.amountDue}::numeric * ${minPaidRatio}::numeric
                     AS covered
            FROM crypto_receipts WHERE invoice_id = ${invoiceId}`;
          if (!sum?.covered) {
            return {
              kind: 'PARTIAL' as const,
              received: normalizeDecimal(sum?.received ?? '0'),
              due: normalizeDecimal(order.amountDue),
            };
          }
          await tx`
            INSERT INTO payment_events (event_id, order_id, result)
            VALUES (${`crypto:${invoiceId}:${txid}`}, ${order.id}, 'SUCCEEDED')`;
          await tx`UPDATE crypto_invoices SET paid_at = now() WHERE id = ${invoiceId}`;
          return { kind: 'PAID' as const, licenseKey: await payOrder(tx, order, generateKey) };
        }),
      );
    },

    async findPurchaseReceipt(orderId) {
      const [row] = await sql<
        (Omit<PurchaseReceipt, 'crypto'> & {
          cryptoMethod: string | null;
          cryptoAmountDue: string | null;
          cryptoReceived: string | null;
        })[]
      >`
        SELECT o.id AS order_id, u.email, l.key AS license_key, l.tier,
               p.id AS plan_id, p.name AS plan_name, l.duration_days,
               o.amount_cents AS price_cents, o.paid_at,
               i.method AS crypto_method, i.amount_due::text AS crypto_amount_due,
               r.received::text AS crypto_received
        FROM orders o
        JOIN users u ON u.id = o.user_id
        JOIN plans p ON p.id = o.plan_id
        JOIN licenses l ON l.order_id = o.id
        LEFT JOIN crypto_invoices i ON i.order_id = o.id AND i.paid_at IS NOT NULL
        LEFT JOIN LATERAL (
          SELECT sum(value_coin) AS received FROM crypto_receipts WHERE invoice_id = i.id
        ) r ON true
        WHERE o.id = ${orderId} AND o.status = 'PAID'`;
      if (!row || row.paidAt === null) return null;
      const { cryptoMethod, cryptoAmountDue, cryptoReceived, ...receipt } = row;
      return {
        ...receipt,
        paidAt: row.paidAt,
        crypto:
          cryptoMethod === null || cryptoAmountDue === null || cryptoReceived === null
            ? null
            : {
                method: cryptoMethod,
                amountDue: normalizeDecimal(cryptoAmountDue),
                received: normalizeDecimal(cryptoReceived),
              },
      };
    },

    async listExtraPayments({ minExtra, limit, offset }) {
      // Aggregates over no receipts give one NULL row: `ON r.received IS NOT NULL` drops it.
      const rows = await sql<ExtraPayment[]>`
        SELECT i.id AS invoice_id, i.order_id, o.status AS order_status, u.email AS owner_email,
               i.method, i.address_in, i.amount_due::text AS amount_due,
               r.received::text AS received,
               (r.received - CASE WHEN i.paid_at IS NULL THEN 0 ELSE i.amount_due END
                  - coalesce(i.refunded_coin, 0))::text AS extra,
               coalesce(i.refunded_coin, 0)::text AS refunded,
               i.paid_at IS NOT NULL AS paid_order, r.txids, r.last_received_at
        FROM crypto_invoices i
        JOIN orders o ON o.id = i.order_id
        JOIN users u ON u.id = o.user_id
        JOIN LATERAL (
          SELECT sum(value_coin) AS received,
                 jsonb_agg(txid ORDER BY received_at, txid) AS txids,
                 max(received_at) AS last_received_at
          FROM crypto_receipts WHERE invoice_id = i.id
        ) r ON r.received IS NOT NULL
        WHERE o.status <> 'PENDING'
          AND r.received - CASE WHEN i.paid_at IS NULL THEN 0 ELSE i.amount_due END
              - coalesce(i.refunded_coin, 0) >= ${minExtra}::numeric
        ORDER BY r.last_received_at DESC, i.id
        LIMIT ${limit} OFFSET ${offset}`;
      return rows.map((row) => ({
        ...row,
        amountDue: normalizeDecimal(row.amountDue),
        received: normalizeDecimal(row.received),
        extra: normalizeDecimal(row.extra),
        refunded: normalizeDecimal(row.refunded),
      }));
    },

    async listAdminOrders({ email, licenseKey, status, limit, offset }) {
      const where = [
        sql`true`,
        ...(status === undefined ? [] : [sql`o.status = ${status}`]),
        ...(email === undefined ? [] : [sql`strpos(u.email, ${email}) > 0`]),
        ...(licenseKey === undefined ? [] : [sql`l.key = ${licenseKey}`]),
      ];
      return adminOrders(where, limit, offset);
    },

    async findAdminOrder(id) {
      const [order] = await adminOrders([sql`o.id = ${id}`], 1, 0);
      if (!order) return null;
      const [license] = await sql<LicenseRow[]>`SELECT * FROM licenses WHERE order_id = ${id}`;
      const invoices = await sql<(CryptoInvoiceView & { receipts: RawReceipt[] })[]>`
        SELECT i.*, coalesce(sum(r.value_coin), 0)::text AS received,
               coalesce(
                 jsonb_agg(
                   jsonb_build_object(
                     'txid', r.txid, 'valueCoin', r.value_coin::text, 'receivedAt', r.received_at
                   )
                   ORDER BY r.received_at, r.txid
                 ) FILTER (WHERE r.txid IS NOT NULL),
                 '[]'::jsonb
               ) AS receipts
        FROM crypto_invoices i
        LEFT JOIN crypto_receipts r ON r.invoice_id = i.id
        WHERE i.order_id = ${id}
        GROUP BY i.id
        ORDER BY i.created_at DESC, i.id`;
      const details: AdminOrderDetails = {
        ...order,
        license: license ?? null,
        invoices: invoices.map((row): AdminInvoiceView => ({
          ...viewOut(row),
          receipts: row.receipts.map((r) => ({
            txid: r.txid,
            valueCoin: normalizeDecimal(r.valueCoin),
            receivedAt: new Date(r.receivedAt),
          })),
        })),
      };
      return details;
    },

    async markRefunded({ invoiceId, amount, note }) {
      return sql.begin(async (tx) => {
        // The order row lock serializes this with recordCryptoReceipt on the same order.
        const [locked] = await tx<{ orderStatus: string }[]>`
          SELECT o.status AS order_status
          FROM crypto_invoices i JOIN orders o ON o.id = i.order_id
          WHERE i.id = ${invoiceId}
          FOR UPDATE OF o`;
        if (!locked) throw notFound('Invoice');
        const [state] = await tx<
          { due: string; paid: boolean; refunded: string; received: string }[]
        >`
          SELECT i.amount_due::text AS due, i.paid_at IS NOT NULL AS paid,
                 coalesce(i.refunded_coin, 0)::text AS refunded,
                 coalesce((SELECT sum(value_coin) FROM crypto_receipts WHERE invoice_id = i.id), 0)::text
                   AS received
          FROM crypto_invoices i WHERE i.id = ${invoiceId}`;
        if (!state) throw notFound('Invoice');
        const extra =
          toMicros(state.received) -
          (state.paid ? toMicros(state.due) : 0n) -
          toMicros(state.refunded);
        const marked = refundAmount(locked.orderStatus, extra, amount);
        const total = toMicros(state.refunded) + marked;
        await tx`
          UPDATE crypto_invoices
          SET refunded_coin = ${fromMicros(total)}, refunded_at = now(),
              refund_note = coalesce(${note}, refund_note)
          WHERE id = ${invoiceId}`;
        return { invoiceId, refunded: fromMicros(total), remaining: fromMicros(extra - marked) };
      });
    },

    async listUserLicenses(userId) {
      return sql<LicenseRow[]>`
        SELECT * FROM licenses WHERE user_id = ${userId} ORDER BY created_at DESC`;
    },

    async listLicenses({ status, email, limit, offset }) {
      // strpos, not LIKE: '%' and '_' typed by the admin stay plain characters.
      return sql<LicenseWithOwner[]>`
        SELECT l.*, u.email AS owner_email
        FROM licenses l LEFT JOIN users u ON u.id = l.user_id
        WHERE true
        ${status === undefined ? sql`` : sql`AND l.status = ${status}`}
        ${email === undefined ? sql`` : sql`AND strpos(u.email, ${email}) > 0`}
        ORDER BY l.created_at DESC
        LIMIT ${limit} OFFSET ${offset}`;
    },

    async listUsers({ email, limit, offset }) {
      return sql<UserWithLicenseCount[]>`
        SELECT u.id, u.email, u.role, u.created_at,
               (SELECT count(*)::int FROM licenses l WHERE l.user_id = u.id) AS license_count
        FROM users u
        ${email === undefined ? sql`` : sql`WHERE strpos(u.email, ${email}) > 0`}
        ORDER BY u.created_at DESC, u.id
        LIMIT ${limit} OFFSET ${offset}`;
    },

    issueLicenses({ count, tier, model, durationDays, generateKey }) {
      return sql.begin(async (tx) => {
        const issued: LicenseRow[] = [];
        // One multi-row INSERT; a key that collides is skipped by ON CONFLICT and generated again.
        // The keys travel as one comma-joined string (keys never contain a comma): the client
        // runs with fetch_types off, so it cannot send a text[] parameter.
        for (let attempt = 1; issued.length < count; attempt += 1) {
          if (attempt > MAX_KEY_ATTEMPTS) {
            throw new Error(`could not generate ${count} unique license keys`);
          }
          const keys = Array.from({ length: count - issued.length }, () =>
            generateKey(tier, model),
          );
          const rows = await tx<LicenseRow[]>`
            INSERT INTO licenses (key, tier, model, duration_days)
            SELECT k, ${tier}::text, ${model}::text, ${durationDays}::int
            FROM unnest(string_to_array(${keys.join(',')}, ${','})) AS k
            ON CONFLICT (key) DO NOTHING
            RETURNING *`;
          issued.push(...rows);
        }
        return issued;
      });
    },

    async issueLicense({ userId, tier, model, durationDays, generateKey }) {
      return sql.begin(async (tx) => {
        if (userId !== null) {
          // Check the FK target up front (FOR KEY SHARE blocks a concurrent delete) instead of
          // letting 23503 reach the client as 500 (spec.md §4.10).
          const [owner] = await tx`SELECT 1 FROM users WHERE id = ${userId} FOR KEY SHARE`;
          if (!owner) throw notFound('User');
        }
        return insertLicense(tx, userId, null, tier, model, durationDays, generateKey);
      });
    },

    async banLicense(id) {
      const [row] = await sql<LicenseRow[]>`
        UPDATE licenses SET status = 'BANNED' WHERE id = ${id} RETURNING *`;
      return row ?? null;
    },

    async resetHwid(id) {
      const [row] = await sql<LicenseRow[]>`
        UPDATE licenses SET hwid = NULL WHERE id = ${id} RETURNING *`;
      return row ?? null;
    },
  };
  return repository;
}
