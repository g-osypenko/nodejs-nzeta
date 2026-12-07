import type { FastifyPluginAsync } from 'fastify';
import {
  AdminExtraPaymentsQuery,
  AdminListQuery,
  AdminOrdersQuery,
  InvoiceIdParams,
  RefundBody,
  toAdminOrderDetailsDto,
  toAdminOrderDto,
  AdminUsersQuery,
  CardPaymentBody,
  CryptoInvoiceBody,
  CreateOrderBody,
  IdempotencyKeyHeader,
  IdParams,
  IssueLicenseBatchBody,
  IssueLicenseBody,
  toAdminUserDto,
  toCryptoInvoiceDto,
  toCryptoMethodDto,
  toExtraPaymentDto,
  toLicenseDto,
  toOrderDetailsDto,
  toOrderDto,
  toPlanDto,
  WebhookBody,
} from './licenses.schemas.js';
import type { RateLimit } from '../../shared/rate-limit.js';
import type { LicensesService } from './licenses.service.js';

const TEN_MINUTES = 10 * 60_000;
/** Orders per buyer: a real buyer places a few; each one is a row. */
const ORDERS: RateLimit = { max: 20, windowMs: TEN_MINUTES, by: 'user' };
/** Invoices and renewals per buyer: each one is a request to the payment provider. */
const INVOICES: RateLimit = { max: 20, windowMs: TEN_MINUTES, by: 'user' };

export function licensesRoutes(licenses: LicensesService): FastifyPluginAsync {
  return async (app) => {
    // --- shop ---
    app.get('/plans', async () => (await licenses.listPlans()).map(toPlanDto));

    app.post('/orders', { config: { rateLimit: ORDERS } }, async (request, reply) => {
      const key = IdempotencyKeyHeader.parse(request.headers['idempotency-key']);
      const { planId, model } = CreateOrderBody.parse(request.body);
      const { order, created } = await licenses.createOrder(planId, key, model ?? null);
      return reply.code(created ? 201 : 200).send(toOrderDto(order));
    });

    app.get('/orders/:id', async (request) => {
      const { id } = IdParams.parse(request.params);
      return toOrderDetailsDto(await licenses.getOrder(id));
    });

    app.get('/payments/crypto-methods', async () =>
      licenses.cryptoMethods().map(toCryptoMethodDto),
    );

    /** Everything the order page offers: card first, then the crypto networks. */
    app.get('/payments/methods', async () => ({
      card: licenses.cardAvailable(),
      crypto: licenses.cryptoMethods().map(toCryptoMethodDto),
    }));

    /** Card services for this order, cheapest first, each at its own price. */
    app.get('/orders/:id/card-providers', async (request) => {
      const { id } = IdParams.parse(request.params);
      return licenses.cardOptions(id);
    });

    app.post('/orders/:id/card', { config: { rateLimit: INVOICES } }, async (request, reply) => {
      const { id } = IdParams.parse(request.params);
      const { provider } = CardPaymentBody.parse(request.body);
      const { invoice, url, created } = await licenses.startCardPayment(id, provider);
      return reply.code(created ? 201 : 200).send({ url, invoice: toCryptoInvoiceDto(invoice) });
    });

    app.post('/orders/:id/crypto', { config: { rateLimit: INVOICES } }, async (request, reply) => {
      const { id } = IdParams.parse(request.params);
      const { method } = CryptoInvoiceBody.parse(request.body);
      const { invoice, created } = await licenses.createCryptoInvoice(id, method);
      return reply.code(created ? 201 : 200).send(toCryptoInvoiceDto(invoice));
    });

    // Provider callback (GET with query parameters). The signature covers the raw query string,
    // so it is taken from the request line as received, never rebuilt from parsed parameters.
    app.get('/payments/crypto/callback', async (request, reply) => {
      const url = request.raw.url ?? '';
      const mark = url.indexOf('?');
      const header = (name: string): string | undefined => {
        const value = request.headers[name];
        return Array.isArray(value) ? value[0] : value;
      };
      await licenses.handleCryptoCallback({
        rawQuery: mark === -1 ? '' : url.slice(mark + 1),
        signature: header('x-paygate-signature'),
        keyId: header('x-paygate-key-id'),
      });
      // Any answer but "ok" makes the provider repeat the callback.
      return reply.type('text/plain').send('ok');
    });

    app.post('/payments/webhook', async (request) => {
      const secret = request.headers['x-webhook-secret'];
      const outcome = await licenses.handleWebhook(
        typeof secret === 'string' ? secret : '',
        WebhookBody.parse(request.body),
      );
      return { received: true, outcome: outcome.kind };
    });

    app.get('/licenses', async () => (await licenses.myLicenses()).map(toLicenseDto));

    // --- admin ---
    app.get('/admin/licenses', async (request) => {
      const views = await licenses.adminList(AdminListQuery.parse(request.query));
      return views.map((l) => ({ ...toLicenseDto(l), ownerEmail: l.ownerEmail }));
    });

    app.get('/admin/payments/extra', async (request) =>
      (await licenses.adminExtraPayments(AdminExtraPaymentsQuery.parse(request.query))).map(
        toExtraPaymentDto,
      ),
    );

    app.post('/admin/payments/extra/:invoiceId/refund', async (request) => {
      const { invoiceId } = InvoiceIdParams.parse(request.params);
      return licenses.adminMarkRefunded({ invoiceId, ...RefundBody.parse(request.body ?? {}) });
    });

    app.get('/admin/orders', async (request) => {
      const { key, ...filter } = AdminOrdersQuery.parse(request.query);
      return (await licenses.adminOrders({ ...filter, licenseKey: key })).map(toAdminOrderDto);
    });

    app.get('/admin/orders/:id', async (request) => {
      const { id } = IdParams.parse(request.params);
      return toAdminOrderDetailsDto(await licenses.adminOrder(id));
    });

    app.get('/admin/users', async (request) =>
      (await licenses.adminUsers(AdminUsersQuery.parse(request.query))).map(toAdminUserDto),
    );

    app.post('/admin/licenses', async (request, reply) => {
      const license = await licenses.adminIssue(IssueLicenseBody.parse(request.body));
      return reply.code(201).send(toLicenseDto(license));
    });

    app.post('/admin/licenses/batch', async (request, reply) => {
      const issued = await licenses.adminIssueBatch(IssueLicenseBatchBody.parse(request.body));
      return reply.code(201).send(issued.map(toLicenseDto));
    });

    app.post('/admin/licenses/:id/ban', async (request) => {
      const { id } = IdParams.parse(request.params);
      return toLicenseDto(await licenses.adminBan(id));
    });

    app.post('/admin/licenses/:id/reset-hwid', async (request) => {
      const { id } = IdParams.parse(request.params);
      return toLicenseDto(await licenses.adminResetHwid(id));
    });
  };
}
