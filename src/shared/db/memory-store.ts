import type {
  ConfigRow,
  CryptoInvoiceRow,
  CryptoReceiptRow,
  LicenseRow,
  LicenseTier,
  LoaderModel,
  LoaderRelease,
  LoaderSelf,
  LoaderSession,
  LoginChallengeRow,
  OrderRow,
  PaymentEventRow,
  PlanRow,
  SessionRow,
  UserRow,
} from './rows.js';

/**
 * Static in-memory "database" for the prototype stage (DATA_SOURCE=memory).
 * Atomicity: Node runs JS on one thread, so a repository method that checks and
 * writes without an `await` in between cannot interleave with another request.
 */
export interface MemoryStore {
  users: Map<string, UserRow>;
  sessions: Map<string, SessionRow>;
  loginChallenges: Map<string, LoginChallengeRow>;
  plans: Map<string, PlanRow>;
  orders: Map<string, OrderRow>;
  paymentEvents: Map<string, PaymentEventRow>;
  licenses: Map<string, LicenseRow>;
  configs: Map<string, ConfigRow>;
  cryptoInvoices: Map<string, CryptoInvoiceRow>;
  /** Keyed by `${invoiceId}:${txid}` — the primary key of crypto_receipts. */
  cryptoReceipts: Map<string, CryptoReceiptRow>;
  /** Keyed by token_hash. */
  loaderSessions: Map<string, LoaderSession>;
  loaderReleases: Map<string, LoaderRelease>;
  /** Keyed by key_id. */
  loaderModels: Map<string, LoaderModel>;
  loaderSelf: Map<string, LoaderSelf>;
}

/**
 * Reference data — the same rows as migrations/001_init.sql (legacy, RETIRED by
 * data/004_retire_legacy_plans.sql) and data/003_plans_engine_tiers.sql.
 */
export const PLANS: readonly PlanRow[] = [
  legacy('monthly', 'Monthly', 30, 999),
  legacy('quarterly', 'Quarterly', 90, 2499),
  legacy('yearly', 'Yearly', 365, 7999),
  subscription('engine-monthly', 'Engine', 'ENGINE', 30, 1100),
  subscription('engine-quarterly', 'Engine', 'ENGINE', 90, 3000),
  subscription('ready-monthly', 'Ready Engine', 'READY_ENGINE', 30, 1600),
  subscription('ready-quarterly', 'Ready Engine', 'READY_ENGINE', 90, 4300),
  {
    id: 'lifetime',
    name: 'Lifetime',
    tier: 'READY_ENGINE',
    kind: 'LIFETIME',
    status: 'COMING_SOON',
    durationDays: null,
    priceCents: 0,
  },
];

function subscription(
  id: string,
  name: string,
  tier: LicenseTier,
  durationDays: number,
  priceCents: number,
): PlanRow {
  return { id, name, tier, kind: 'SUBSCRIPTION', status: 'ON_SALE', durationDays, priceCents };
}

function legacy(id: string, name: string, durationDays: number, priceCents: number): PlanRow {
  return { ...subscription(id, name, 'ENGINE', durationDays, priceCents), status: 'RETIRED' };
}

export function createMemoryStore(): MemoryStore {
  return {
    users: new Map(),
    sessions: new Map(),
    loginChallenges: new Map(),
    plans: new Map(PLANS.map((p) => [p.id, p])),
    orders: new Map(),
    paymentEvents: new Map(),
    licenses: new Map(),
    configs: new Map(),
    cryptoInvoices: new Map(),
    cryptoReceipts: new Map(),
    loaderSessions: new Map(),
    loaderReleases: new Map(),
    loaderModels: new Map(),
    loaderSelf: new Map(),
  };
}
