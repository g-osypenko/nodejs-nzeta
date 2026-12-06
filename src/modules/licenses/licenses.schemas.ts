import { z } from 'zod';
import type { CryptoInvoiceRow, LicenseRow, OrderRow, PlanRow } from '../../shared/db/rows.js';
import { isExpired } from '../../shared/license-key.js';
import type { OrderWithLicense, UserWithLicenseCount } from './licenses.repository.js';

export const IdParams = z.object({ id: z.uuid() });

export const CreateOrderBody = z.object({ planId: z.string().min(1).max(64) });

/** Client-generated key that makes POST /orders safe to retry. */
export const IdempotencyKeyHeader = z
  .string({ error: 'Idempotency-Key header is required' })
  .min(8)
  .max(128);

export const CryptoInvoiceBody = z.object({ method: z.string().min(1).max(32) });

export interface CryptoInvoiceDto {
  id: string;
  orderId: string;
  /** Provider coin id, e.g. trc20_usdt: network and token. */
  method: string;
  /** Exact amount to send, decimal string in the token (≈ USD for stablecoins). */
  amount: string;
  address: string;
  createdAt: string;
}

export function toCryptoInvoiceDto(i: CryptoInvoiceRow): CryptoInvoiceDto {
  return {
    id: i.id,
    orderId: i.orderId,
    method: i.method,
    amount: i.amountDue,
    address: i.addressIn,
    createdAt: i.createdAt.toISOString(),
  };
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

export const IssueLicenseBody = z.object({
  durationDays: z.number().int().min(1).max(3650),
  userId: z.uuid().nullable().default(null),
  tier: z.enum(['ENGINE', 'READY_ENGINE']).default('ENGINE'),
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
  };
}

export interface LicenseDto {
  id: string;
  key: string;
  /** EXPIRED is derived from expiresAt, never stored (spec.md §2). */
  status: string;
  tier: string;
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
