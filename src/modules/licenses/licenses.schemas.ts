import { z } from 'zod';
import type { LicenseRow, OrderRow, PlanRow, ReadyModel } from '../../shared/db/rows.js';
import { isExpired, READY_MODELS } from '../../shared/license-key.js';
import type {
  AdminOrderRow,
  ExtraPayment,
  OrderWithLicense,
  UserWithLicenseCount,
} from './licenses.repository.js';
import type { AdminOrderView, CryptoPayment, OrderDetails } from './licenses.service.js';

export const IdParams = z.object({ id: z.uuid() });

export const CreateOrderBody = z.object({
  planId: z.string().min(1).max(64),
  /** Ready model for a Ready Engine plan (required there, refused for Engine). */
  model: z.enum(READY_MODELS as [ReadyModel, ...ReadyModel[]]).optional(),
});

/** Client-generated key that makes POST /orders safe to retry. */
export const IdempotencyKeyHeader = z
  .string({ error: 'Idempotency-Key header is required' })
  .min(8)
  .max(128);

export const CryptoInvoiceBody = z.object({ method: z.string().min(1).max(32) });

export interface CryptoInvoiceDto {
  id: string;
  orderId: string;
  /** Provider coin id, e.g. trc20_usdt: network and token; `card` for a card payment. */
  method: string;
  /** Exact amount to send, decimal string in the token (≈ USD for stablecoins); card: USD charged. */
  amount: string;
  address: string;
  /** AWAITING | PARTIAL (send `remaining` to the same address) | EXPIRED (choose the network again). */
  status: string;
  /** Sum of the transactions received so far, decimal string. */
  received: string;
  remaining: string;
  /** Countdown from the server's clock (immune to a wrong clock on the buyer's device); `null` after money arrived. */
  secondsLeft: number | null;
  expiresAt: string | null;
  createdAt: string;
}

export function toCryptoInvoiceDto(i: CryptoPayment): CryptoInvoiceDto {
  return {
    id: i.id,
    orderId: i.orderId,
    method: i.method,
    amount: i.amountDue,
    address: i.addressIn,
    status: i.status,
    received: i.received,
    remaining: i.remaining,
    secondsLeft: i.secondsLeft,
    expiresAt: i.expiresAt?.toISOString() ?? null,
    createdAt: i.createdAt.toISOString(),
  };
}

export interface CryptoMethodDto {
  id: string;
  network: string;
  token: string;
}

export function toCryptoMethodDto(id: string): CryptoMethodDto {
  const [network = '', token = ''] = id.split('_');
  return { id, network: network.toUpperCase(), token: token.toUpperCase() };
}

/** POST /orders/:id/card: the card service chosen from GET /orders/:id/card-providers. */
export const CardPaymentBody = z.object({ provider: z.string().min(1).max(32) });

/** POST /orders/:id/card: the card service's page to send the buyer to, and the card invoice. */
export interface CardPaymentDto {
  url: string;
  invoice: CryptoInvoiceDto;
}

export const WebhookBody = z.object({
  eventId: z.string().min(1).max(128),
  orderId: z.uuid(),
  result: z.enum(['SUCCEEDED', 'FAILED']),
});
export type WebhookEvent = z.infer<typeof WebhookBody>;

const page = {
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
};

/** Part of an email: emails are stored lowercase (users_email CHECK), so the search is too. */
const EmailPart = z.string().trim().toLowerCase().min(1).max(254).optional();

export const AdminListQuery = z.object({
  status: z.enum(['UNACTIVATED', 'ACTIVE', 'BANNED']).optional(),
  email: EmailPart,
  ...page,
});

export const AdminUsersQuery = z.object({ email: EmailPart, ...page });

/** Below ~1 USDT a refund costs about as much in network fees as it returns. */
export const AdminExtraPaymentsQuery = z.object({
  minExtra: z
    .string()
    .regex(/^\d{1,9}(\.\d{1,6})?$/, 'minExtra: a non-negative decimal')
    .default('1'),
  ...page,
});

const Decimal = z.string().regex(/^\d{1,9}(\.\d{1,6})?$/, 'a non-negative decimal, up to 6 places');

export const InvoiceIdParams = z.object({ invoiceId: z.uuid() });

/** Mark a refund: `amount` defaults to everything still to refund; `note` e.g. the refund txid. */
export const RefundBody = z.object({
  amount: Decimal.nullable().default(null),
  note: z.string().trim().min(1).max(500).nullable().default(null),
});

export const AdminOrdersQuery = z.object({
  email: EmailPart,
  key: z.string().trim().toUpperCase().min(1).max(64).optional(),
  status: z.enum(['PENDING', 'PAID', 'FAILED']).optional(),
  ...page,
});

export interface AdminOrderDto extends OrderDto {
  ownerEmail: string;
  cryptoReceived: string;
}

export function toAdminOrderDto(o: AdminOrderRow): AdminOrderDto {
  return { ...toOrderDto(o), ownerEmail: o.ownerEmail, cryptoReceived: o.cryptoReceived };
}

export interface AdminInvoiceDto {
  id: string;
  method: string;
  address: string;
  amount: string;
  /** PAID (paid the order) | EXTRA (money to refund) | AWAITING | PARTIAL | EXPIRED */
  status: string;
  received: string;
  remaining: string;
  createdAt: string;
  expiresAt: string | null;
  paidAt: string | null;
  refunded: string;
  refundedAt: string | null;
  refundNote: string | null;
  receipts: { txid: string; amount: string; receivedAt: string }[];
}

/** GET /admin/orders/:id: the order, its license and every invoice with its transactions. */
export function toAdminOrderDetailsDto(o: AdminOrderView): AdminOrderDto & {
  license: LicenseDto | null;
  invoices: AdminInvoiceDto[];
} {
  return {
    ...toAdminOrderDto(o),
    license: o.license ? toLicenseDto(o.license) : null,
    invoices: o.invoices.map((i) => ({
      id: i.id,
      method: i.method,
      address: i.addressIn,
      amount: i.amountDue,
      status: i.status,
      received: i.received,
      remaining: i.remaining,
      createdAt: i.createdAt.toISOString(),
      expiresAt: i.expiresAt?.toISOString() ?? null,
      paidAt: i.paidAt?.toISOString() ?? null,
      refunded: i.refundedCoin ?? '0',
      refundedAt: i.refundedAt?.toISOString() ?? null,
      refundNote: i.refundNote,
      receipts: i.receipts.map((r) => ({
        txid: r.txid,
        amount: r.valueCoin,
        receivedAt: r.receivedAt.toISOString(),
      })),
    })),
  };
}

export interface ExtraPaymentDto {
  invoiceId: string;
  orderId: string;
  orderStatus: string;
  ownerEmail: string;
  method: string;
  address: string;
  amountDue: string;
  received: string;
  extra: string;
  refunded: string;
  paidOrder: boolean;
  txids: string[];
  lastReceivedAt: string;
}

export function toExtraPaymentDto(p: ExtraPayment): ExtraPaymentDto {
  return {
    invoiceId: p.invoiceId,
    orderId: p.orderId,
    orderStatus: p.orderStatus,
    ownerEmail: p.ownerEmail,
    method: p.method,
    address: p.addressIn,
    amountDue: p.amountDue,
    received: p.received,
    extra: p.extra,
    refunded: p.refunded,
    paidOrder: p.paidOrder,
    txids: p.txids,
    lastReceivedAt: p.lastReceivedAt.toISOString(),
  };
}

export const IssueLicenseBody = z.object({
  durationDays: z.number().int().min(1).max(3650),
  userId: z.uuid().nullable().default(null),
  tier: z.enum(['ENGINE', 'READY_ENGINE']).default('ENGINE'),
  /** Ready Engine only: the ready model the key brings (prefix OW-/RW-/AL-). */
  model: z
    .enum(READY_MODELS as [ReadyModel, ...ReadyModel[]])
    .nullable()
    .default(null),
});

/** POST /admin/licenses/batch: keys without an owner, up to 100 at once. */
export const IssueLicenseBatchBody = IssueLicenseBody.omit({ userId: true }).extend({
  count: z.number().int().min(1).max(100),
});

export interface PlanDto {
  id: string;
  name: string;
  tier: string;
  kind: string;
  status: string;
  /** `null` for a lifetime plan. */
  durationDays: number | null;
  /** `null` while the plan is not on sale: a placeholder price must never reach a buyer. */
  priceCents: number | null;
}

export function toPlanDto(p: PlanRow): PlanDto {
  return {
    id: p.id,
    name: p.name,
    tier: p.tier,
    kind: p.kind,
    status: p.status,
    durationDays: p.durationDays,
    priceCents: p.status === 'ON_SALE' ? p.priceCents : null,
  };
}

export interface OrderDto {
  id: string;
  planId: string;
  status: string;
  amountCents: number;
  processId: string;
  createdAt: string;
  paidAt: string | null;
  licenseKey: string | null;
  model: string | null;
}

/** GET /orders/:id: the order and, while it is PENDING, the crypto invoice to show. */
export function toOrderDetailsDto(o: OrderDetails): OrderDto & { crypto: CryptoInvoiceDto | null } {
  return { ...toOrderDto(o), crypto: o.crypto ? toCryptoInvoiceDto(o.crypto) : null };
}

export function toOrderDto(o: OrderRow | OrderWithLicense): OrderDto {
  return {
    id: o.id,
    planId: o.planId,
    status: o.status,
    amountCents: o.amountCents,
    processId: o.processId,
    createdAt: o.createdAt.toISOString(),
    paidAt: o.paidAt?.toISOString() ?? null,
    licenseKey: 'licenseKey' in o ? o.licenseKey : null,
    model: o.model,
  };
}

export interface LicenseDto {
  id: string;
  key: string;
  /** EXPIRED is derived from expiresAt, never stored (spec.md §2). */
  status: string;
  tier: string;
  /** Ready model the key brings (its prefix); `null` for Engine and admin-issued keys. */
  model: string | null;
  hwid: string | null;
  durationDays: number;
  activatedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export function toLicenseDto(l: LicenseRow): LicenseDto {
  return {
    id: l.id,
    key: l.key,
    status: l.status !== 'BANNED' && isExpired(l.expiresAt) ? 'EXPIRED' : l.status,
    tier: l.tier,
    model: l.model,
    hwid: l.hwid,
    durationDays: l.durationDays,
    activatedAt: l.activatedAt?.toISOString() ?? null,
    expiresAt: l.expiresAt?.toISOString() ?? null,
    createdAt: l.createdAt.toISOString(),
  };
}

export interface AdminUserDto {
  id: string;
  email: string;
  role: string;
  createdAt: string;
  licenseCount: number;
}

export function toAdminUserDto(u: UserWithLicenseCount): AdminUserDto {
  return {
    id: u.id,
    email: u.email,
    role: u.role,
    createdAt: u.createdAt.toISOString(),
    licenseCount: u.licenseCount,
  };
}
