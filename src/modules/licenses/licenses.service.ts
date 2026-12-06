import { timingSafeEqual } from 'node:crypto';
import {
  adoptProcessId,
  currentProcessId,
  requireRole,
  requireUser,
} from '../../shared/context.js';
import type { LicenseRow, LicenseTier, OrderRow, PlanRow } from '../../shared/db/rows.js';
import { AppError, notFound } from '../../shared/errors.js';
import { generateLicenseKey } from '../../shared/license-key.js';
import { logger } from '../../shared/logger.js';
import type {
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
}

function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createLicensesService({
  repo,
  webhookSecret,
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
