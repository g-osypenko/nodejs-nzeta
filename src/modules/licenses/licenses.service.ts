import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  adoptProcessId,
  currentProcessId,
  requireRole,
  requireUser,
} from '../../shared/context.js';
import type {
  CryptoInvoiceRow,
  LicenseRow,
  LicenseTier,
  OrderRow,
  PlanRow,
} from '../../shared/db/rows.js';
import { AppError, notFound } from '../../shared/errors.js';
import { generateLicenseKey } from '../../shared/license-key.js';
import { logger } from '../../shared/logger.js';
import { centsToDecimal } from '../../shared/money.js';
import {
  isCryptoMethod,
  type CryptoMethod,
  type PaymentProvider,
  type RawCallback,
} from './licenses.payments.js';
import type {
  CryptoReceiptOutcome,
  LicenseFilter,
  LicensesRepository,
  LicenseWithOwner,
  OrderWithLicense,
  PaymentOutcome,
  UserFilter,
  UserWithLicenseCount,
} from './licenses.repository.js';
import type { WebhookEvent } from './licenses.schemas.js';

export interface LicensesService {
  listPlans(): Promise<PlanRow[]>;
  createOrder(
    planId: string,
    idempotencyKey: string,
  ): Promise<{ order: OrderRow; created: boolean }>;
  getOrder(id: string): Promise<OrderWithLicense>;
  handleWebhook(secret: string, event: WebhookEvent): Promise<PaymentOutcome>;
  myLicenses(): Promise<LicenseRow[]>;
  /** Crypto networks the buyer can choose from. */
  cryptoMethods(): readonly CryptoMethod[];
  /** Deposit address and exact amount for paying one's own PENDING order on one network. */
  createCryptoInvoice(
    orderId: string,
    method: string,
  ): Promise<{ invoice: CryptoInvoiceRow; created: boolean }>;
  /** Provider callback: credits a verified payment; the result kind goes to the log. */
  handleCryptoCallback(callback: RawCallback): Promise<CryptoCallbackResult>;
  adminList(filter: LicenseFilter): Promise<LicenseWithOwner[]>;
  adminUsers(filter: UserFilter): Promise<UserWithLicenseCount[]>;
  adminIssue(input: {
    userId: string | null;
    tier: LicenseTier;
    durationDays: number;
  }): Promise<LicenseRow>;
  adminBan(id: string): Promise<LicenseRow>;
  adminResetHwid(id: string): Promise<LicenseRow>;
}

export interface LicensesServiceDeps {
  repo: LicensesRepository;
  webhookSecret: string;
  payments: PaymentProvider;
}

export type CryptoCallbackResult =
  CryptoReceiptOutcome['kind'] | 'PENDING' | 'UNKNOWN_INVOICE' | 'IGNORED';

/**
 * A crypto order is paid once the receipts reach 98 % of the amount due (the SDK's rule): the buyer
 * already pays the fees on top, the margin absorbs rounding by wallets and exchanges.
 */
export const CRYPTO_MIN_PAID_RATIO = 0.98;

/** Price grossed up so that after the provider keeps `feeRate` the full price remains, in cents. */
export function grossUpCents(priceCents: number, feeRate: number): number {
  const keepBp = 10_000 - Math.round(feeRate * 10_000);
  return Math.ceil((priceCents * 10_000) / keepBp - 1e-9);
}

function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createLicensesService({
  repo,
  webhookSecret,
  payments,
}: LicensesServiceDeps): LicensesService {
  const service: LicensesService = {
    async listPlans() {
      return repo.listPlans();
    },

    async createOrder(planId, idempotencyKey) {
      const user = requireUser();
      const plan = await repo.findPlan(planId);
      if (!plan) throw notFound('Plan');
      if (plan.status !== 'ON_SALE') {
        throw new AppError('PLAN_NOT_AVAILABLE', `Plan ${plan.id} cannot be ordered`);
      }

      const result = await repo.createOrder({
        userId: user.id,
        planId: plan.id,
        amountCents: plan.priceCents,
        idempotencyKey,
        processId: currentProcessId(),
      });
      if (!result.created && result.order.planId !== planId) {
        throw new AppError(
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key was already used for another plan',
        );
      }
      // A replay continues the original checkout process.
      adoptProcessId(result.order.processId);
      logger.info({ orderId: result.order.id, created: result.created }, 'order placed');
      return result;
    },

    async getOrder(id) {
      const user = requireUser();
      const order = await repo.findOrder(id);
      // Someone else's order is reported as missing: do not reveal that it exists.
      if (!order || (order.userId !== user.id && user.role !== 'ADMIN')) throw notFound('Order');
      return order;
    },

    async handleWebhook(secret, event) {
      if (!secretMatches(secret, webhookSecret)) {
        throw new AppError('INVALID_WEBHOOK_SECRET', 'Invalid webhook secret');
      }
      const order = await repo.findOrder(event.orderId);
      if (!order) throw notFound('Order');
      adoptProcessId(order.processId);

      const outcome = await repo.applyPayment({ ...event, generateKey: generateLicenseKey });
      logger.info(
        { orderId: order.id, eventId: event.eventId, outcome: outcome.kind },
        'payment event applied',
      );
      return outcome;
    },

    async myLicenses() {
      return repo.listUserLicenses(requireUser().id);
    },

    cryptoMethods() {
      return payments.cryptoMethods();
    },

    async createCryptoInvoice(orderId, method) {
      const user = requireUser();
      if (!isCryptoMethod(method) || !payments.cryptoMethods().includes(method)) {
        throw new AppError(
          'PAYMENT_METHOD_UNAVAILABLE',
          `Payment method ${method} is not accepted`,
        );
      }
      const order = await repo.findOrder(orderId);
      // Someone else's order is reported as missing, as in getOrder.
      if (!order || order.userId !== user.id) throw notFound('Order');
      if (order.status !== 'PENDING') {
        throw new AppError('ORDER_NOT_PAYABLE', `Order is already ${order.status}`);
      }
      adoptProcessId(order.processId);

      const existing = await repo.findCryptoInvoice(order.id, method);
      if (existing) return { invoice: existing, created: false };

      // The id is chosen here: the provider's callback URL must carry it before the row exists.
      const id = randomUUID();
      const deposit = await payments.createDeposit(id, method);
      const dueCents =
        grossUpCents(order.amountCents, payments.cryptoFeeRate) + deposit.networkFeeCents;
      const invoice = await repo.createCryptoInvoice({
        id,
        orderId: order.id,
        method,
        amountDue: centsToDecimal(dueCents),
        addressIn: deposit.addressIn,
        ipnToken: deposit.ipnToken,
      });
      logger.info({ orderId: order.id, method, amountDue: invoice.amountDue }, 'crypto invoice');
      return { invoice, created: invoice.id === id };
    },

    async handleCryptoCallback(callback) {
      const verdict = await payments.verifyCallback(callback);
      if (verdict.kind === 'REJECTED') {
        logger.warn({ reason: verdict.reason }, 'crypto callback rejected');
        throw new AppError('FORBIDDEN', 'Callback rejected');
      }
      if (verdict.kind === 'PENDING') return 'PENDING';

      const invoice = await repo.findCryptoInvoiceById(verdict.invoiceId);
      if (!invoice) {
        // Signed by the provider with our token, yet unknown: acknowledge so it is not retried forever.
        logger.error(
          { invoiceId: verdict.invoiceId, txid: verdict.txid },
          'crypto callback for an unknown invoice',
        );
        return 'UNKNOWN_INVOICE';
      }
      const order = await repo.findOrder(invoice.orderId);
      if (order) adoptProcessId(order.processId);
      const sameAddress = verdict.addressIn.toLowerCase() === invoice.addressIn.toLowerCase();
      if (verdict.coin !== invoice.method || !sameAddress) {
        logger.warn(
          { invoiceId: invoice.id, coin: verdict.coin, method: invoice.method, sameAddress },
          'crypto callback does not match the invoice',
        );
        return 'IGNORED';
      }

      const outcome = await repo.recordCryptoReceipt({
        invoiceId: invoice.id,
        txid: verdict.txid,
        valueCoin: verdict.valueCoin,
        minPaidRatio: CRYPTO_MIN_PAID_RATIO,
        generateKey: generateLicenseKey,
      });
      const log = {
        orderId: invoice.orderId,
        invoiceId: invoice.id,
        txid: verdict.txid,
        outcome: outcome.kind,
      };
      if (outcome.kind === 'LATE') {
        logger.warn(
          { ...log, orderStatus: outcome.orderStatus, valueCoin: verdict.valueCoin },
          'crypto payment for a closed order: refund by hand',
        );
      } else if (outcome.kind === 'PARTIAL') {
        logger.info(
          { ...log, received: outcome.received, due: outcome.due },
          'crypto payment is short',
        );
      } else {
        logger.info(log, 'crypto payment applied');
      }
      return outcome.kind;
    },

    async adminList(filter) {
      requireRole('ADMIN');
      // The repository returns the ready read model (one JOIN), never fetch owners row by row.
      return repo.listLicenses(filter);
    },

    async adminUsers(filter) {
      requireRole('ADMIN');
      return repo.listUsers(filter);
    },

    async adminIssue({ userId, tier, durationDays }) {
      requireRole('ADMIN');
      const license = await repo.issueLicense({
        userId,
        tier,
        durationDays,
        generateKey: generateLicenseKey,
      });
      logger.info({ licenseId: license.id }, 'license issued by admin');
      return license;
    },

    async adminBan(id) {
      requireRole('ADMIN');
      const license = await repo.banLicense(id);
      if (!license) throw notFound('License');
      logger.info({ licenseId: id }, 'license banned');
      return license;
    },

    async adminResetHwid(id) {
      requireRole('ADMIN');
      const license = await repo.resetHwid(id);
      if (!license) throw notFound('License');
      logger.info({ licenseId: id }, 'license hwid reset');
      return license;
    },
  };
  return service;
}
