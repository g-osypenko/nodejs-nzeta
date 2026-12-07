import type { UserRole } from '../../shared/context.js';
import type {
  CryptoInvoiceRow,
  LicenseRow,
  LicenseStatus,
  LicenseTier,
  OrderRow,
  PaymentResult,
  PlanRow,
} from '../../shared/db/rows.js';

export interface NewOrder {
  userId: string;
  planId: string;
  amountCents: number;
  idempotencyKey: string;
  processId: string;
}

export interface OrderWithLicense extends OrderRow {
  licenseKey: string | null;
}

export interface PaymentInput {
  eventId: string;
  orderId: string;
  result: PaymentResult;
  /** The license gets the tier of the ordered plan; the key prefix follows it. */
  generateKey: (tier: LicenseTier) => string;
}

export type PaymentOutcome =
  { kind: 'DUPLICATE' } | { kind: 'FAILED' } | { kind: 'PAID'; licenseKey: string };

export interface LicenseFilter {
  status?: LicenseStatus | undefined;
  /** Part of the owner's email (lowercase); licenses without an owner never match. */
  email?: string | undefined;
  limit: number;
  offset: number;
}

export interface UserFilter {
  /** Part of the email (lowercase). */
  email?: string | undefined;
  limit: number;
  offset: number;
}

/** Admin user search read model: the account and how many licenses it owns, one query. */
export interface UserWithLicenseCount {
  id: string;
  email: string;
  role: UserRole;
  createdAt: Date;
  licenseCount: number;
}

/** Admin registry read model: license + owner email, produced by a single query. */
export interface LicenseWithOwner extends LicenseRow {
  ownerEmail: string | null;
}

export interface NewLicense {
  userId: string | null;
  tier: LicenseTier;
  durationDays: number;
  generateKey: (tier: LicenseTier) => string;
}

export interface NewCryptoInvoice {
  /** Chosen by the caller: the provider's callback URL already carries it. */
  id: string;
  orderId: string;
  method: string;
  amountDue: string;
  addressIn: string;
  ipnToken: string;
}

export interface CryptoReceiptInput {
  invoiceId: string;
  txid: string;
  valueCoin: string;
  /** The order is paid once the receipts of the invoice add up to amountDue × minPaidRatio. */
  minPaidRatio: number;
  generateKey: (tier: LicenseTier) => string;
}

export type CryptoReceiptOutcome =
  | { kind: 'DUPLICATE' }
  | { kind: 'PARTIAL'; received: string; due: string }
  | { kind: 'PAID'; licenseKey: string }
  /** Money arrived for an order that is no longer PENDING (paid twice, another network): refund by hand. */
  | { kind: 'LATE'; orderStatus: string };

/** Port of the licenses module (shop + admin registry). */
export interface LicensesRepository {
  /** Plans shown in the shop (ON_SALE and COMING_SOON): subscriptions by tier and term, then lifetime. */
  listPlans(): Promise<PlanRow[]>;
  findPlan(id: string): Promise<PlanRow | null>;
  /** Idempotent by (userId, idempotencyKey): a replay returns the existing order with `created: false`. */
  createOrder(order: NewOrder): Promise<{ order: OrderRow; created: boolean }>;
  findOrder(id: string): Promise<OrderWithLicense | null>;
  /**
   * Atomic: records the provider event (dedupe by eventId), closes the order and,
   * on success, issues exactly one license for it.
   * @throws AppError NOT_FOUND | ORDER_NOT_PAYABLE
   */
  applyPayment(input: PaymentInput): Promise<PaymentOutcome>;
  listUserLicenses(userId: string): Promise<LicenseRow[]>;
  findCryptoInvoice(orderId: string, method: string): Promise<CryptoInvoiceRow | null>;
  findCryptoInvoiceById(id: string): Promise<CryptoInvoiceRow | null>;
  /** Idempotent by (orderId, method): a concurrent duplicate returns the invoice that won. */
  createCryptoInvoice(invoice: NewCryptoInvoice): Promise<CryptoInvoiceRow>;
  /**
   * Atomic: credits the transaction once, adds up the receipts of the invoice and, when they cover
   * the amount due, closes the order and issues exactly one license (as applyPayment does).
   * @throws AppError NOT_FOUND (unknown invoice)
   */
  recordCryptoReceipt(input: CryptoReceiptInput): Promise<CryptoReceiptOutcome>;
  /** One query regardless of page size (no N+1, spec.md §4.8). */
  listLicenses(filter: LicenseFilter): Promise<LicenseWithOwner[]>;
  /** Admin user search, newest first; one query with the license count (no N+1). */
  listUsers(filter: UserFilter): Promise<UserWithLicenseCount[]>;
  issueLicense(input: NewLicense): Promise<LicenseRow>;
  banLicense(id: string): Promise<LicenseRow | null>;
  resetHwid(id: string): Promise<LicenseRow | null>;
}
