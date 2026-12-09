import type { AppConfig } from './shared/config.js';
import { assertDbReachable, createDb } from './shared/db/client.js';
import { createMemoryStore, type MemoryStore } from './shared/db/memory-store.js';
import { createBrevoTransport } from './shared/mail.js';
import type { AuthRepository, LoginCodeRepository } from './modules/auth/auth.repository.js';
import {
  createMemoryAuthRepository,
  createMemoryLoginCodeRepository,
} from './modules/auth/auth.repository.memory.js';
import {
  createPostgresAuthRepository,
  createPostgresLoginCodeRepository,
} from './modules/auth/auth.repository.postgres.js';
import type { AuthService, Mailer } from '@lch/auth-core';
import { createAppAuth } from './modules/auth/auth.adapters.js';
import {
  createConsoleMailer,
  createMemoryMailer,
  createTransportMailer,
  type SentMail,
} from './modules/auth/auth.mailer.js';
import {
  createConsolePurchaseMailer,
  createMemoryPurchaseMailer,
  createTransportPurchaseMailer,
  type PurchaseLetter,
  type PurchaseMailer,
} from './modules/licenses/licenses.mailer.js';
import type { ConfigsRepository } from './modules/configs/configs.repository.js';
import { createMemoryConfigsRepository } from './modules/configs/configs.repository.memory.js';
import { createPostgresConfigsRepository } from './modules/configs/configs.repository.postgres.js';
import { createConfigsService, type ConfigsService } from './modules/configs/configs.service.js';
import type { LicensesRepository } from './modules/licenses/licenses.repository.js';
import { createMemoryLicensesRepository } from './modules/licenses/licenses.repository.memory.js';
import { createPostgresLicensesRepository } from './modules/licenses/licenses.repository.postgres.js';
import {
  createLicensesService,
  type LicensesService,
} from './modules/licenses/licenses.service.js';
import { createFakePaymentProvider } from './modules/licenses/licenses.payments.fake.js';
import type { PaymentProvider } from './modules/licenses/licenses.payments.js';
import { createDisabledPaymentProvider } from './modules/licenses/licenses.payments.none.js';
import { createPayGateProvider } from './modules/licenses/licenses.payments.paygate.js';
import type { LoaderRepository } from './modules/loader/loader.repository.js';
import { createMemoryLoaderRepository } from './modules/loader/loader.repository.memory.js';
import { createPostgresLoaderRepository } from './modules/loader/loader.repository.postgres.js';
import { createDiskBlobStore } from './modules/loader/loader.blobs.js';
import { createLoaderService, type LoaderService } from './modules/loader/loader.service.js';

export interface Repositories {
  auth: AuthRepository;
  loginCodes: LoginCodeRepository;
  licenses: LicensesRepository;
  configs: ConfigsRepository;
  loader: LoaderRepository;
}

export interface Services {
  auth: AuthService;
  licenses: LicensesService;
  configs: ConfigsService;
  loader: LoaderService;
}

export interface Container {
  config: AppConfig;
  services: Services;
  /** Letters of MAILER=memory (tests, smoke); `null` for the other mailers. */
  outbox: readonly SentMail[] | null;
  /** Purchase letters of MAILER=memory; `null` for the other mailers. */
  purchaseOutbox: readonly PurchaseLetter[] | null;
  /** The store of DATA_SOURCE=memory (tests seed and inspect it); `null` on Postgres. */
  memoryStore: MemoryStore | null;
  /** Throws if a backing resource is unavailable (used by GET /health). */
  checkHealth(): Promise<'memory' | 'up'>;
  close(): Promise<void>;
}

interface DataLayer {
  repos: Repositories;
  memoryStore: MemoryStore | null;
  checkHealth(): Promise<'memory' | 'up'>;
  close(): Promise<void>;
}

function createMemoryDataLayer(): DataLayer {
  const store = createMemoryStore();
  return {
    repos: {
      auth: createMemoryAuthRepository(store),
      loginCodes: createMemoryLoginCodeRepository(store),
      licenses: createMemoryLicensesRepository(store),
      configs: createMemoryConfigsRepository(store),
      loader: createMemoryLoaderRepository(store),
    },
    memoryStore: store,
    checkHealth: async () => 'memory',
    close: async () => undefined,
  };
}

async function createPostgresDataLayer(config: AppConfig): Promise<DataLayer> {
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required for DATA_SOURCE=postgres');
  const sql = createDb({
    url: config.databaseUrl,
    max: config.dbPoolMax,
    statementTimeoutMs: config.dbStatementTimeoutMs,
  });
  // Fail fast: explicit pool initialisation + SELECT now() before the server accepts traffic.
  await assertDbReachable(sql).catch(async (err: unknown) => {
    await sql.end({ timeout: 1 });
    throw new Error('Database is unreachable at startup', { cause: err });
  });
  const layer: DataLayer = {
    repos: {
      auth: createPostgresAuthRepository(sql),
      loginCodes: createPostgresLoginCodeRepository(sql),
      licenses: createPostgresLicensesRepository(sql),
      configs: createPostgresConfigsRepository(sql),
      loader: createPostgresLoaderRepository(sql),
    },
    memoryStore: null,
    checkHealth: async () => {
      await sql`SELECT 1`;
      return 'up';
    },
    close: () => sql.end({ timeout: 5 }),
  };
  return layer;
}

/**
 * Composition root (ADR 0005): the only place that knows concrete implementations.
 * One implementation per run, chosen by DATA_SOURCE.
 */
export async function createContainer(config: AppConfig): Promise<Container> {
  const data =
    config.dataSource === 'postgres'
      ? await createPostgresDataLayer(config)
      : createMemoryDataLayer();
  const { repos } = data;

  // Letters (ADR 0011): Brevo in production, the log in development, an outbox in tests.
  const appBaseUrl = config.appBaseUrl ?? `http://${config.host}:${config.port}`;
  const purchaseLinks = { appBaseUrl, supportUrl: config.supportUrl };
  let mailer: Mailer;
  let outbox: SentMail[] | null = null;
  let purchaseMailer: PurchaseMailer;
  let purchaseOutbox: PurchaseLetter[] | null = null;
  if (config.mailer === 'memory') {
    const memory = createMemoryMailer(appBaseUrl);
    mailer = memory.mailer;
    outbox = memory.outbox;
    const purchases = createMemoryPurchaseMailer(purchaseLinks);
    purchaseMailer = purchases.mailer;
    purchaseOutbox = purchases.outbox;
  } else if (config.brevo) {
    const transport = createBrevoTransport(config.brevo);
    mailer = createTransportMailer(transport, appBaseUrl);
    purchaseMailer = createTransportPurchaseMailer(transport, purchaseLinks);
  } else {
    mailer = createConsoleMailer(appBaseUrl);
    purchaseMailer = createConsolePurchaseMailer(purchaseLinks);
  }

  // Crypto payments: the fake provider signs with WEBHOOK_SECRET (config forbids it in production).
  const payments: PaymentProvider = config.payments.paygate
    ? createPayGateProvider(config.payments.paygate)
    : config.payments.provider === 'none'
      ? createDisabledPaymentProvider()
      : createFakePaymentProvider(config.webhookSecret);

  const services: Services = {
    auth: createAppAuth({
      store: repos.auth,
      codes: repos.loginCodes,
      mailer,
      sessionTtlHours: config.sessionTtlHours,
      codeTtlMinutes: config.loginCodeTtlMinutes,
      fixedCode: config.devLoginCode,
    }),
    licenses: createLicensesService({
      repo: repos.licenses,
      // The development webhook only with the fake provider (never next to real payments).
      webhookSecret: config.payments.provider === 'fake' ? config.webhookSecret : null,
      payments,
      mailer: purchaseMailer,
      cardProviderFeeRate: config.payments.cardProviderFeeRate,
    }),
    configs: createConfigsService({ repo: repos.configs }),
    loader: createLoaderService({
      repo: repos.loader,
      blobs: createDiskBlobStore(config.loader.blobDir),
      modelsSecret: config.loader.modelsSecret,
      releaseToken: config.loader.releaseToken,
    }),
  };

  // The admin has no password either: the account exists with role ADMIN and signs in by code.
  await services.auth.ensureAdmin(config.adminEmail);

  return {
    config,
    services,
    outbox,
    purchaseOutbox,
    memoryStore: data.memoryStore,
    checkHealth: data.checkHealth,
    close: data.close,
  };
}
