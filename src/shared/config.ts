import { z } from 'zod';

/** A merchant's own PayGate endpoint, e.g. api-myshop-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to. */
const PAYGATE_DEDICATED_HOST = /^api-(?:[a-z0-9]{1,34}-)?[0-9a-f]{24}\.paygate\.to$/;
/** A bare host name: no scheme, port, path or trailing dot. */
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * PayGate API host (docs/product/payments.md): the merchant's dedicated api-….paygate.to or their
 * own white-label domain in front of it. Any other paygate.to host is refused: the shared
 * api.paygate.to no longer accepts requests, so a shop configured with it could not take money.
 * Same rule as PayGate's own WooCommerce plugin.
 */
const hostName = (name: string): z.ZodString =>
  z
    .string()
    .trim()
    .toLowerCase()
    .regex(HOST_NAME, `${name} must be a host name only, without https:// or a path`);
const isPayGateHost = (host: string): boolean =>
  host === 'paygate.to' || host.endsWith('.paygate.to');

const PayGateApiDomain = hostName('PAYGATE_API_DOMAIN').refine(
  (host) => PAYGATE_DEDICATED_HOST.test(host) || !isPayGateHost(host),
  'PAYGATE_API_DOMAIN must be your dedicated api-….paygate.to endpoint (the shared api.paygate.to is closed) or your own API domain',
);

const EnvSchema = z
  .object({
    PORT: z.coerce.number().int().positive().default(3000),
    HOST: z.string().min(1).default('127.0.0.1'), // loopback by default; set 0.0.0.0 explicitly in containers
    DATA_SOURCE: z.enum(['memory', 'postgres']).default('postgres'),
    DATABASE_URL: z.string().min(1).optional(),
    DB_POOL_MAX: z.coerce.number().int().positive().default(10),
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
    WEBHOOK_SECRET: z.string().min(16, 'WEBHOOK_SECRET must be at least 16 chars'),
    ADMIN_EMAIL: z.email(),
    SESSION_TTL_HOURS: z.coerce.number().int().positive().default(24),
    GIT_COMMIT: z.string().min(1).default('dev-local'),
    DEBUG_HEADERS: z.stringbool().default(false),
    WEB_DIST_DIR: z.string().min(1).optional(),
    DEBUG_RUNTIME: z.stringbool().default(false),
    // Passwordless sign-in and cookie session (ADR 0011)
    APP_BASE_URL: z
      .url()
      .transform((u) => u.replace(/\/+$/, ''))
      .optional(),
    COOKIE_SECURE: z.stringbool().default(true),
    MAILER: z.enum(['console', 'memory', 'brevo']).default('console'),
    // Real sending (docs/product/mail.md): the API key and a sender on the domain verified in Brevo.
    BREVO_API_KEY: z.string().min(1).optional(),
    MAIL_FROM: z.email().optional(),
    MAIL_FROM_NAME: z.string().min(1).max(70).default('nzeta'),
    MAIL_REPLY_TO: z.email().optional(),
    // Proxies whose X-Forwarded-For is trusted (proxy-addr syntax): "loopback" behind Caddy or
    // cloudflared on the same host. Unset = the socket address is the client (direct exposure).
    TRUST_PROXY: z.string().min(1).optional(),
    // Where buyers ask for help: the letter after a purchase links to it.
    SUPPORT_URL: z.url().default('https://discord.gg/pwJBp5ErDD'),
    LOGIN_CODE_TTL_MINUTES: z.coerce.number().int().positive().max(60).default(10),
    // Development only: every sign-in code is this fixed value (e.g. 11111111 = "1111-1111").
    DEV_LOGIN_CODE: z
      .string()
      .regex(/^\d{6,8}$/, 'DEV_LOGIN_CODE must be 6-8 digits')
      .optional(),
    // Crypto payments (docs/product/payments.md): fake = development addresses, never in production;
    // none = no way to pay (a production image before PayGate is configured).
    PAYMENTS_PROVIDER: z.enum(['fake', 'paygate', 'none']).default('fake'),
    PAYGATE_API_DOMAIN: PayGateApiDomain.optional(),
    PAYGATE_CALLBACK_URL: z.url().optional(),
    PAYGATE_CALLBACK_SECRET: z
      .string()
      .min(32, 'PAYGATE_CALLBACK_SECRET must be at least 32 chars')
      .optional(),
    PAYGATE_WALLET_EVM: z
      .string()
      .regex(/^0x[0-9a-fA-F]{40}$/, 'EVM address 0x… expected')
      .optional(),
    PAYGATE_WALLET_TRON: z
      .string()
      .regex(/^T[1-9A-HJ-NP-Za-km-z]{33}$/, 'TRON address T… expected')
      .optional(),
    PAYGATE_WALLET_SOL: z
      .string()
      .regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'Solana address (base58, 32–44 chars) expected')
      .optional(),
    PAYGATE_WALLET_TON: z.string().min(48).max(67).optional(),
    // Card payments: the hosted payment page opens on this host (our own domain, proxied to the
    // endpoint). Without it card payments are off.
    PAYGATE_CHECKOUT_DOMAIN: hostName('PAYGATE_CHECKOUT_DOMAIN').optional(),
    // Estimated fee of the card service itself. PayGate states its own share per service (2–7 %);
    // the buyer pays both on top of the price (docs/product/payments.md).
    PAYGATE_CARD_PROVIDER_FEE_PERCENT: z.coerce.number().min(0).max(20).default(4),
    // Loader distribution (docs/product/loader-contract.md). Without the secret the loader gets no
    // model keys, without the token nothing can be published; both answer 503 LOADER_UNAVAILABLE.
    LOADER_MODELS_SECRET: z
      .string()
      .min(32, 'LOADER_MODELS_SECRET must be at least 32 chars')
      .optional(),
    LOADER_RELEASE_TOKEN: z
      .string()
      .min(32, 'LOADER_RELEASE_TOKEN must be at least 32 chars')
      .optional(),
    LOADER_BLOB_DIR: z.string().min(1).default('var/loader-blobs'),
    NODE_ENV: z.string().optional(),
  })
  .refine((env) => env.DATA_SOURCE === 'memory' || env.DATABASE_URL !== undefined, {
    message: 'DATABASE_URL is required when DATA_SOURCE=postgres',
    path: ['DATABASE_URL'],
  })
  .refine((env) => env.PAYMENTS_PROVIDER !== 'fake' || env.NODE_ENV !== 'production', {
    message:
      'PAYMENTS_PROVIDER=fake shows buyers fake addresses: not allowed when NODE_ENV=production',
    path: ['PAYMENTS_PROVIDER'],
  })
  .refine(
    (env) =>
      env.PAYMENTS_PROVIDER !== 'paygate' ||
      (env.PAYGATE_API_DOMAIN !== undefined &&
        env.PAYGATE_CALLBACK_URL !== undefined &&
        env.PAYGATE_CALLBACK_SECRET !== undefined &&
        [
          env.PAYGATE_WALLET_EVM,
          env.PAYGATE_WALLET_TRON,
          env.PAYGATE_WALLET_SOL,
          env.PAYGATE_WALLET_TON,
        ].some((w) => w !== undefined)),
    {
      message:
        'PAYMENTS_PROVIDER=paygate needs PAYGATE_API_DOMAIN, PAYGATE_CALLBACK_URL, PAYGATE_CALLBACK_SECRET and at least one PAYGATE_WALLET_*',
      path: ['PAYMENTS_PROVIDER'],
    },
  )
  // PayGate's own hosts are refused (checkout.paygate.to is closed). The dedicated endpoint itself
  // works for a test without a domain, but it shows the endpoint to buyers, who could get it blocked.
  .refine(
    (env) =>
      env.PAYGATE_CHECKOUT_DOMAIN === undefined ||
      !isPayGateHost(env.PAYGATE_CHECKOUT_DOMAIN) ||
      (env.PAYGATE_CHECKOUT_DOMAIN === env.PAYGATE_API_DOMAIN && env.NODE_ENV !== 'production'),
    {
      message:
        'PAYGATE_CHECKOUT_DOMAIN must be your own domain (e.g. pay.your-shop.com); the dedicated endpoint is allowed for tests only, never when NODE_ENV=production',
      path: ['PAYGATE_CHECKOUT_DOMAIN'],
    },
  )
  .refine(
    (env) =>
      env.MAILER !== 'brevo' ||
      (env.BREVO_API_KEY !== undefined &&
        env.MAIL_FROM !== undefined &&
        env.APP_BASE_URL !== undefined),
    {
      // Without APP_BASE_URL the link in a letter would point at the server's own host:port.
      message: 'MAILER=brevo needs BREVO_API_KEY, MAIL_FROM and APP_BASE_URL',
      path: ['MAILER'],
    },
  )
  // A fixed sign-in code is a skeleton key: it must never reach a production process.
  .refine((env) => env.DEV_LOGIN_CODE === undefined || env.NODE_ENV !== 'production', {
    message: 'DEV_LOGIN_CODE is not allowed when NODE_ENV=production',
    path: ['DEV_LOGIN_CODE'],
  });

export interface AppConfig {
  port: number;
  host: string;
  dataSource: 'memory' | 'postgres';
  databaseUrl: string | null;
  dbPoolMax: number;
  dbStatementTimeoutMs: number;
  webhookSecret: string;
  /** Account that exists with role ADMIN from the first start; signs in by code like everyone. */
  adminEmail: string;
  sessionTtlHours: number;
  gitCommit: string;
  /** Adds x-db-queries to responses (dev/smoke only). */
  debugHeaders: boolean;
  /** Built frontend (web/dist) served on the same origin; null = API only (ADR 0008). */
  webDistDir: string | null;
  /** Exposes GET /debug/runtime (CPU, ELU, event-loop delay, RSS) for load tests only. */
  debugRuntime: boolean;
  /**
   * Public origin of the site, e.g. https://nodejs-nzeta.onrender.com: links in sign-in emails and
   * the Origin that cookie-authenticated mutations must come from (CSRF). `null` = the request host.
   */
  appBaseUrl: string | null;
  /** `Secure` flag of the session cookie; false only for plain-http local development. */
  cookieSecure: boolean;
  /** console = letter in the log (development); memory = in-process outbox (tests, smoke). */
  mailer: 'console' | 'memory' | 'brevo';
  /** Set only when MAILER=brevo. */
  brevo: {
    apiKey: string;
    from: { email: string; name: string };
    replyTo?: string;
  } | null;
  supportUrl: string;
  /** Fastify trustProxy: `null` = trust no proxy. */
  trustProxy: string | null;
  loginCodeTtlMinutes: number;
  /** Development only: the fixed value of every sign-in code; `null` = random codes. */
  devLoginCode: string | null;
  /** Loader distribution: program files, ready models, sessions (docs/product/loader-contract.md). */
  loader: {
    /** HMAC secret the model keys derive from; `null` = no model keys (503). */
    modelsSecret: string | null;
    /** Bearer token of the publishing API (/admin/loader/*); `null` = publishing is off (503). */
    releaseToken: string | null;
    /** Folder of the stored files: <dir>/<first 2 of sha256>/<sha256>.zst */
    blobDir: string;
  };
  /** Payment provider; `paygate` is set only for PayGate. */
  payments: {
    provider: 'fake' | 'paygate' | 'none';
    /** Estimated card service fee the buyer pays on top, besides the gateway's share, e.g. 0.04. */
    cardProviderFeeRate: number;
    paygate: {
      apiDomain: string;
      callbackUrl: string;
      callbackSecret: string;
      wallets: { evm?: string; tron?: string; sol?: string; ton?: string };
      /** Hosted card page host; absent = no card payments. */
      checkoutDomain?: string;
    } | null;
  };
}

/** Validates the environment once at startup; an invalid env fails the process immediately. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const e = parsed.data;
  return {
    port: e.PORT,
    host: e.HOST,
    dataSource: e.DATA_SOURCE,
    databaseUrl: e.DATABASE_URL ?? null,
    dbPoolMax: e.DB_POOL_MAX,
    dbStatementTimeoutMs: e.DB_STATEMENT_TIMEOUT_MS,
    webhookSecret: e.WEBHOOK_SECRET,
    adminEmail: e.ADMIN_EMAIL.toLowerCase(),
    sessionTtlHours: e.SESSION_TTL_HOURS,
    gitCommit: e.GIT_COMMIT,
    debugHeaders: e.DEBUG_HEADERS,
    webDistDir: e.WEB_DIST_DIR ?? null,
    debugRuntime: e.DEBUG_RUNTIME,
    appBaseUrl: e.APP_BASE_URL ?? null,
    cookieSecure: e.COOKIE_SECURE,
    mailer: e.MAILER,
    brevo:
      e.MAILER === 'brevo' && e.BREVO_API_KEY !== undefined && e.MAIL_FROM !== undefined
        ? {
            apiKey: e.BREVO_API_KEY,
            from: { email: e.MAIL_FROM, name: e.MAIL_FROM_NAME },
            ...(e.MAIL_REPLY_TO === undefined ? {} : { replyTo: e.MAIL_REPLY_TO }),
          }
        : null,
    supportUrl: e.SUPPORT_URL,
    trustProxy: e.TRUST_PROXY ?? null,
    loginCodeTtlMinutes: e.LOGIN_CODE_TTL_MINUTES,
    devLoginCode: e.DEV_LOGIN_CODE ?? null,
    loader: {
      modelsSecret: e.LOADER_MODELS_SECRET ?? null,
      releaseToken: e.LOADER_RELEASE_TOKEN ?? null,
      blobDir: e.LOADER_BLOB_DIR,
    },
    payments: {
      provider: e.PAYMENTS_PROVIDER,
      cardProviderFeeRate: e.PAYGATE_CARD_PROVIDER_FEE_PERCENT / 100,
      paygate:
        e.PAYMENTS_PROVIDER === 'paygate' &&
        e.PAYGATE_API_DOMAIN !== undefined &&
        e.PAYGATE_CALLBACK_URL !== undefined &&
        e.PAYGATE_CALLBACK_SECRET !== undefined
          ? {
              apiDomain: e.PAYGATE_API_DOMAIN,
              callbackUrl: e.PAYGATE_CALLBACK_URL,
              callbackSecret: e.PAYGATE_CALLBACK_SECRET,
              wallets: {
                ...(e.PAYGATE_WALLET_EVM === undefined ? {} : { evm: e.PAYGATE_WALLET_EVM }),
                ...(e.PAYGATE_WALLET_TRON === undefined ? {} : { tron: e.PAYGATE_WALLET_TRON }),
                ...(e.PAYGATE_WALLET_SOL === undefined ? {} : { sol: e.PAYGATE_WALLET_SOL }),
                ...(e.PAYGATE_WALLET_TON === undefined ? {} : { ton: e.PAYGATE_WALLET_TON }),
              },
              ...(e.PAYGATE_CHECKOUT_DOMAIN === undefined
                ? {}
                : { checkoutDomain: e.PAYGATE_CHECKOUT_DOMAIN }),
            }
          : null,
    },
  };
}
