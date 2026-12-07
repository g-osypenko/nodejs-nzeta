import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  adoptProcessId,
  currentProcessId,
  requireRole,
  requireUser,
  type AuthUser,
} from '../../shared/context.js';
import type {
  LicenseRow,
  LicenseTier,
  OrderRow,
  PlanRow,
  ReadyModel,
} from '../../shared/db/rows.js';
import { AppError, notFound } from '../../shared/errors.js';
import { generateLicenseKey, READY_MODELS } from '../../shared/license-key.js';
import { logger } from '../../shared/logger.js';
import { centsToDecimal, fromMicros, toMicros } from '../../shared/money.js';
import {
  CARD_COINS,
  CARD_METHOD,
  isCryptoMethod,
  type CryptoMethod,
  type PaymentProvider,
  type RawCallback,
} from './licenses.payments.js';
import type {
  AdminOrderDetails,
  AdminOrderFilter,
  AdminOrderRow,
  CryptoInvoiceView,
  CryptoReceiptOutcome,
  ExtraPayment,
  ExtraPaymentFilter,
  LicenseFilter,
  LicensesRepository,
  LicenseWithOwner,
  OrderWithLicense,
  PaymentOutcome,
  RefundMark,
  RefundResult,
  UserFilter,
  UserWithLicenseCount,
} from './licenses.repository.js';
import type { PurchaseMailer } from './licenses.mailer.js';
import type { WebhookEvent } from './licenses.schemas.js';

export interface LicensesService {
  listPlans(): Promise<PlanRow[]>;
  /**
   * A Ready Engine plan needs one of READY_MODELS (it prefixes the key); Engine takes none.
   * @throws AppError VALIDATION_ERROR | PLAN_NOT_AVAILABLE | IDEMPOTENCY_CONFLICT
   */
  createOrder(
    planId: string,
    idempotencyKey: string,
    model: ReadyModel | null,
  ): Promise<{ order: OrderRow; created: boolean }>;
  /** The order, and on a PENDING one the crypto invoice to show. */
  getOrder(id: string): Promise<OrderDetails>;
  handleWebhook(secret: string, event: WebhookEvent): Promise<PaymentOutcome>;
  myLicenses(): Promise<LicenseRow[]>;
  /** Crypto networks the buyer can choose from. */
  cryptoMethods(): readonly CryptoMethod[];
  /** Card payments are configured. */
  cardAvailable(): boolean;
  /**
   * Card services for one's own PENDING order, cheapest first, each with its own price: the plan
   * price grossed up by the gateway's share on that route plus `cardProviderFeeRate`. A service
   * whose minimum is above that price is left out.
   * @throws AppError PAYMENT_METHOD_UNAVAILABLE | ORDER_NOT_PAYABLE | ORDER_PARTLY_PAID
   */
  cardOptions(orderId: string): Promise<CardOption[]>;
  /**
   * The chosen card service's page for one's own PENDING order, at that service's price. One card
   * invoice per order: choosing again (another service, or coming back) reprices it and returns
   * the page. Once money has arrived on it the order goes to support instead.
   * @throws AppError PAYMENT_METHOD_UNAVAILABLE | ORDER_NOT_PAYABLE | ORDER_PARTLY_PAID
   */
  startCardPayment(
    orderId: string,
    provider: string,
  ): Promise<{ invoice: CryptoPayment; url: string; created: boolean }>;
  /**
   * Deposit address and exact amount for paying one's own PENDING order on one network. The same
   * network returns the same invoice; an expired one is renewed (same address, fresh amount).
   * @throws AppError ORDER_PARTLY_PAID when money already arrived on another network's invoice
   */
  createCryptoInvoice(
    orderId: string,
    method: string,
  ): Promise<{ invoice: CryptoPayment; created: boolean }>;
  /** Provider callback: credits a verified payment; the result kind goes to the log. */
  handleCryptoCallback(callback: RawCallback): Promise<CryptoCallbackResult>;
  /** Money received that must be refunded by hand (paid twice, another network, overpaid). */
  adminExtraPayments(filter: ExtraPaymentFilter): Promise<ExtraPayment[]>;
  /** Marks extra money of one invoice as refunded (the refund itself is done in a wallet). */
  adminMarkRefunded(mark: RefundMark): Promise<RefundResult>;
  /** Orders for support: by buyer email, license key or status. */
  adminOrders(filter: AdminOrderFilter): Promise<AdminOrderRow[]>;
  /** One order with everything support needs, invoices with their state at this moment. */
  adminOrder(id: string): Promise<AdminOrderView>;
  adminList(filter: LicenseFilter): Promise<LicenseWithOwner[]>;
  adminUsers(filter: UserFilter): Promise<UserWithLicenseCount[]>;
  /**
   * A key issued by hand (support, a replacement). A Ready Engine key may carry a ready model, as
   * a bought one does; without it the key is RE- and the loader gets no model.
   * @throws AppError VALIDATION_ERROR (a model for Engine) | NOT_FOUND (user)
   */
  adminIssue(input: {
    userId: string | null;
    tier: LicenseTier;
    model: ReadyModel | null;
    durationDays: number;
  }): Promise<LicenseRow>;
  /**
   * `count` keys without an owner at once (giveaways, resellers): the buyer just enters one in
   * the loader. Same rules for the model as adminIssue.
   * @throws AppError VALIDATION_ERROR
   */
  adminIssueBatch(input: {
    count: number;
    tier: LicenseTier;
    model: ReadyModel | null;
    durationDays: number;
  }): Promise<LicenseRow[]>;
  adminBan(id: string): Promise<LicenseRow>;
  adminResetHwid(id: string): Promise<LicenseRow>;
}

/** One card service offered for an order, at its own price. */
export interface CardOption {
  provider: string;
  name: string;
  /** What the buyer is charged with this service, USD decimal string. */
  amount: string;
}

export interface LicensesServiceDeps {
  repo: LicensesRepository;
  /**
   * Shared secret of the development payment webhook (POST /payments/webhook, `npm run dev:pay`);
   * `null` = the webhook is off: with a real provider anyone holding the secret could mark orders paid.
   */
  webhookSecret: string | null;
  payments: PaymentProvider;
  /** The letter with the key once an order is paid. */
  mailer: PurchaseMailer;
  /**
   * Estimated fee of the card service itself (on top of the gateway's share, which the gateway
   * states per service), e.g. 0.04. The buyer pays both on top of the price.
   */
  cardProviderFeeRate: number;
  /** Clock for invoice expiry; tests pass a fixed one. */
  now?: () => Date;
}

/** A crypto quote is offered this long; an invoice that received money never expires. */
export const CRYPTO_INVOICE_TTL_MINUTES = 30;
const INVOICE_TTL_MS = CRYPTO_INVOICE_TTL_MINUTES * 60_000;

/**
 * AWAITING — nothing received, the quote is valid; PARTIAL — some money arrived, send the rest to
 * the same address (never expires); EXPIRED — nothing received in time, choose the network again.
 */
export type CryptoInvoiceStatus = 'AWAITING' | 'PARTIAL' | 'EXPIRED';

/** An invoice as the buyer sees it at this moment. */
export interface CryptoPayment extends CryptoInvoiceView {
  status: CryptoInvoiceStatus;
  /** Whole seconds until the quote expires (0 once expired); `null` after money arrived. */
  secondsLeft: number | null;
  /** Still to send to reach the amount due, decimal string, never negative. */
  remaining: string;
}

export interface OrderDetails extends OrderWithLicense {
  /** The invoice to show on a PENDING order; `null` if there is none or the order is closed. */
  crypto: CryptoPayment | null;
}

/**
 * PAID — this invoice paid the order; EXTRA — money on an invoice of a closed order that did not
 * pay it (to refund); otherwise its state as the buyer would see it.
 */
export type AdminInvoiceStatus = CryptoInvoiceStatus | 'PAID' | 'EXTRA';

export interface AdminOrderView extends Omit<AdminOrderDetails, 'invoices'> {
  invoices: (AdminOrderDetails['invoices'][number] & {
    status: AdminInvoiceStatus;
    remaining: string;
  })[];
}

/** Rows older than migration 005 have no expires_at until the data phase fills it. */
function expiresAtOf(invoice: CryptoInvoiceView): Date {
  return invoice.expiresAt ?? new Date(invoice.createdAt.getTime() + INVOICE_TTL_MS);
}

export function cryptoPaymentAt(invoice: CryptoInvoiceView, now: Date): CryptoPayment {
  const received = toMicros(invoice.received);
  const due = toMicros(invoice.amountDue);
  const remaining = fromMicros(due > received ? due - received : 0n);
  if (received > 0n) return { ...invoice, status: 'PARTIAL', secondsLeft: null, remaining };
  // A card price has no network fee in it, so it never goes stale: the page stays valid.
  if (invoice.method === CARD_METHOD) {
    return { ...invoice, status: 'AWAITING', secondsLeft: null, remaining };
  }
  const secondsLeft = Math.max(
    0,
    Math.ceil((expiresAtOf(invoice).getTime() - now.getTime()) / 1000),
  );
  return { ...invoice, status: secondsLeft > 0 ? 'AWAITING' : 'EXPIRED', secondsLeft, remaining };
}

/** The invoice that received money (the order is bound to it), else the one quoted last. */
function invoiceToShow(invoices: CryptoInvoiceView[]): CryptoInvoiceView | null {
  const funded = invoices.find((i) => toMicros(i.received) > 0n);
  if (funded) return funded;
  let shown: CryptoInvoiceView | null = null;
  for (const i of invoices) {
    if (!shown || expiresAtOf(i) > expiresAtOf(shown)) shown = i;
  }
  return shown;
}

export type CryptoCallbackResult =
  CryptoReceiptOutcome['kind'] | 'PENDING' | 'UNKNOWN_INVOICE' | 'IGNORED';

/**
 * A crypto order is paid once the receipts reach 98 % of the amount due (the SDK's rule): the buyer
 * already pays the fees on top, the margin absorbs rounding by wallets and exchanges.
 */
export const CRYPTO_MIN_PAID_RATIO = 0.98;

/**
 * A card order is paid once 80 % of the card total reaches us. The money arrives after the card
 * service's fee, which is only estimated (`cardProviderFeeRate`); with the default total of
 * 6–11 % on top we never accept less than ~85 % of the plan price. The buyer can see and edit the
 * amount in the payment link: this ratio is also what stops them from paying less (PayGate's own
 * plugins accept 60 %).
 */
export const CARD_MIN_PAID_RATIO = 0.8;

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
  mailer,
  cardProviderFeeRate,
  now: clock = (): Date => new Date(),
}: LicensesServiceDeps): LicensesService {
  /**
   * Runs after the payment is committed. A letter that fails is logged, never thrown: the payment
   * stands, the provider must still get its "ok", and the key is on the buyer's licenses page.
   */
  async function sendPurchaseEmail(orderId: string): Promise<void> {
    try {
      const receipt = await repo.findPurchaseReceipt(orderId);
      if (!receipt) {
        logger.error({ orderId }, 'paid order has no receipt: purchase email not sent');
        return;
      }
      await mailer.sendPurchase(receipt);
      logger.info({ orderId }, 'purchase email sent');
    } catch (err) {
      logger.error({ err, orderId }, 'purchase email failed: the key is still on the site');
    }
  }

  /** Own PENDING order that may still be paid by card: nothing has arrived on any of its invoices. */
  async function payableByCard(orderId: string): Promise<{
    user: AuthUser;
    order: OrderWithLicense;
    invoices: CryptoInvoiceView[];
  }> {
    const user = requireUser();
    if (!payments.cardAvailable()) {
      throw new AppError('PAYMENT_METHOD_UNAVAILABLE', 'Card payments are not accepted');
    }
    const order = await repo.findOrder(orderId);
    // Someone else's order is reported as missing, as in getOrder.
    if (!order || order.userId !== user.id) throw notFound('Order');
    if (order.status !== 'PENDING') {
      throw new AppError('ORDER_NOT_PAYABLE', `Order is already ${order.status}`);
    }
    adoptProcessId(order.processId);
    const invoices = await repo.listCryptoInvoices(order.id);
    // Money that arrived binds the order to its invoice; a second full card charge would overpay.
    const funded = invoices.find((i) => toMicros(i.received) > 0n);
    if (funded) {
      throw new AppError(
        'ORDER_PARTLY_PAID',
        funded.method === CARD_METHOD
          ? 'Order is partly paid by card: support will settle the rest'
          : `Order is partly paid on ${funded.method}: send the rest to the same address`,
      );
    }
    return { user, order, invoices };
  }

  /** Card services that take this price, each with its price, cheapest first. */
  async function cardOffers(priceCents: number): Promise<CardOption[]> {
    const offers = (await payments.cardProviders())
      .map((p) => ({ p, cents: grossUpCents(priceCents, p.feeRate + cardProviderFeeRate) }))
      .filter(({ p, cents }) => cents >= Math.ceil(p.minimumUsd * 100))
      .sort((a, b) => a.cents - b.cents || a.p.name.localeCompare(b.p.name));
    return offers.map(({ p, cents }) => ({
      provider: p.id,
      name: p.name,
      amount: centsToDecimal(cents),
    }));
  }

  const service: LicensesService = {
    async listPlans() {
      return repo.listPlans();
    },

    async createOrder(planId, idempotencyKey, model) {
      const user = requireUser();
      const plan = await repo.findPlan(planId);
      if (!plan) throw notFound('Plan');
      if (plan.status !== 'ON_SALE') {
        throw new AppError('PLAN_NOT_AVAILABLE', `Plan ${plan.id} cannot be ordered`);
      }
      if (plan.tier === 'READY_ENGINE' && model === null) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Ready Engine includes one ready model: choose ${READY_MODELS.join(', ')}`,
        );
      }
      if (plan.tier !== 'READY_ENGINE' && model !== null) {
        throw new AppError('VALIDATION_ERROR', `${plan.name} includes no ready model`);
      }

      const result = await repo.createOrder({
        userId: user.id,
        planId: plan.id,
        amountCents: plan.priceCents,
        idempotencyKey,
        processId: currentProcessId(),
        model,
      });
      if (!result.created && (result.order.planId !== planId || result.order.model !== model)) {
        throw new AppError(
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key was already used for another plan or model',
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
      if (order.status !== 'PENDING') return { ...order, crypto: null };
      const shown = invoiceToShow(await repo.listCryptoInvoices(order.id));
      return { ...order, crypto: shown ? cryptoPaymentAt(shown, clock()) : null };
    },

    async handleWebhook(secret, event) {
      if (webhookSecret === null) {
        throw new AppError('FORBIDDEN', 'The development payment webhook is off');
      }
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
      if (outcome.kind === 'PAID') await sendPurchaseEmail(order.id);
      return outcome;
    },

    async myLicenses() {
      return repo.listUserLicenses(requireUser().id);
    },

    cryptoMethods() {
      return payments.cryptoMethods();
    },

    cardAvailable() {
      return payments.cardAvailable();
    },

    async cardOptions(orderId) {
      const { order } = await payableByCard(orderId);
      return cardOffers(order.amountCents);
    },

    async startCardPayment(orderId, provider) {
      const { user, order, invoices } = await payableByCard(orderId);
      const offer = (await cardOffers(order.amountCents)).find((o) => o.provider === provider);
      if (!offer) {
        throw new AppError(
          'PAYMENT_METHOD_UNAVAILABLE',
          `Card service ${provider} is not available for this order`,
        );
      }
      const now = clock();
      // expires_at only orders the invoices: the one started last is shown (cryptoPaymentAt).
      const expiresAt = new Date(now.getTime() + INVOICE_TTL_MS);
      const amountDue = offer.amount;
      const checkoutFor = (invoiceId: string): ReturnType<PaymentProvider['createCardCheckout']> =>
        payments.createCardCheckout({
          invoiceId,
          amountUsd: amountDue,
          email: user.email,
          provider,
        });

      const existing = invoices.find((i) => i.method === CARD_METHOD);
      if (existing) {
        const checkout = await checkoutFor(existing.id);
        const renewed = await repo.renewCryptoInvoice({ id: existing.id, amountDue, expiresAt });
        logger.info({ orderId: order.id, provider, amountDue }, 'card payment resumed');
        return { invoice: cryptoPaymentAt(renewed, now), url: checkout.url, created: false };
      }

      const id = randomUUID();
      const checkout = await checkoutFor(id);
      const invoice = await repo.createCryptoInvoice({
        id,
        orderId: order.id,
        method: CARD_METHOD,
        amountDue,
        addressIn: checkout.addressIn,
        ipnToken: checkout.ipnToken,
        expiresAt,
      });
      // A concurrent request stored its own card invoice first: send the buyer to that one.
      const url = invoice.id === id ? checkout.url : (await checkoutFor(invoice.id)).url;
      logger.info({ orderId: order.id, provider, amountDue }, 'card payment started');
      return { invoice: cryptoPaymentAt(invoice, now), url, created: invoice.id === id };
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

      const invoices = await repo.listCryptoInvoices(order.id);
      // Receipts add up per invoice: once money arrived, the rest goes to the same address.
      const funded = invoices.find((i) => toMicros(i.received) > 0n);
      if (funded && funded.method !== method) {
        throw new AppError(
          'ORDER_PARTLY_PAID',
          `Order is partly paid on ${funded.method}: send the rest to the same address`,
        );
      }
      const now = clock();
      const expiresAt = new Date(now.getTime() + INVOICE_TTL_MS);
      const priceCents = grossUpCents(order.amountCents, payments.cryptoFeeRate);

      const existing = invoices.find((i) => i.method === method);
      if (existing) {
        if (cryptoPaymentAt(existing, now).status !== 'EXPIRED') {
          return { invoice: cryptoPaymentAt(existing, now), created: false };
        }
        // Same address (the provider keeps forwarding it), fresh network fee, a new 30 minutes.
        const fee = await payments.networkFeeCents(method);
        const renewed = await repo.renewCryptoInvoice({
          id: existing.id,
          amountDue: centsToDecimal(priceCents + fee),
          expiresAt,
        });
        logger.info(
          { orderId: order.id, method, amountDue: renewed.amountDue },
          'crypto invoice renewed',
        );
        return { invoice: cryptoPaymentAt(renewed, now), created: false };
      }

      // The id is chosen here: the provider's callback URL must carry it before the row exists.
      const id = randomUUID();
      const deposit = await payments.createDeposit(id, method);
      const invoice = await repo.createCryptoInvoice({
        id,
        orderId: order.id,
        method,
        amountDue: centsToDecimal(priceCents + deposit.networkFeeCents),
        addressIn: deposit.addressIn,
        ipnToken: deposit.ipnToken,
        expiresAt,
      });
      logger.info({ orderId: order.id, method, amountDue: invoice.amountDue }, 'crypto invoice');
      return { invoice: cryptoPaymentAt(invoice, now), created: invoice.id === id };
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
      const card = invoice.method === CARD_METHOD;
      const coinFits = card ? CARD_COINS.includes(verdict.coin) : verdict.coin === invoice.method;
      if (!coinFits || !sameAddress) {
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
        minPaidRatio: card ? CARD_MIN_PAID_RATIO : CRYPTO_MIN_PAID_RATIO,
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
      if (outcome.kind === 'PAID') await sendPurchaseEmail(invoice.orderId);
      return outcome.kind;
    },

    async adminExtraPayments(filter) {
      requireRole('ADMIN');
      return repo.listExtraPayments(filter);
    },

    async adminMarkRefunded(mark) {
      requireRole('ADMIN');
      const result = await repo.markRefunded(mark);
      logger.info({ ...result, note: mark.note }, 'crypto refund marked');
      return result;
    },

    async adminOrders(filter) {
      requireRole('ADMIN');
      return repo.listAdminOrders(filter);
    },

    async adminOrder(id) {
      requireRole('ADMIN');
      const order = await repo.findAdminOrder(id);
      if (!order) throw notFound('Order');
      const now = clock();
      return {
        ...order,
        invoices: order.invoices.map((i) => {
          const view = cryptoPaymentAt(i, now);
          const extra = order.status !== 'PENDING' && view.status === 'PARTIAL';
          const status: AdminInvoiceStatus = i.paidAt ? 'PAID' : extra ? 'EXTRA' : view.status;
          return { ...i, status, remaining: view.remaining };
        }),
      };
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

    async adminIssue({ userId, tier, model, durationDays }) {
      requireRole('ADMIN');
      if (tier !== 'READY_ENGINE' && model !== null) {
        throw new AppError('VALIDATION_ERROR', 'Only a Ready Engine key carries a ready model');
      }
      const license = await repo.issueLicense({
        userId,
        tier,
        model,
        durationDays,
        generateKey: generateLicenseKey,
      });
      logger.info({ licenseId: license.id }, 'license issued by admin');
      return license;
    },

    async adminIssueBatch({ count, tier, model, durationDays }) {
      requireRole('ADMIN');
      if (tier !== 'READY_ENGINE' && model !== null) {
        throw new AppError('VALIDATION_ERROR', 'Only a Ready Engine key carries a ready model');
      }
      const licenses = await repo.issueLicenses({
        count,
        tier,
        model,
        durationDays,
        generateKey: generateLicenseKey,
      });
      logger.info({ count: licenses.length, tier, model }, 'license batch issued by admin');
      return licenses;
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
