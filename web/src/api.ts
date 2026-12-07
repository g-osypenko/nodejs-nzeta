/**
 * Typed client of the License & Config Hub HTTP API (spec.md §1, prefix /api/v1).
 * Same origin as the page (ADR 0008): relative URLs, no CORS. The session is an httpOnly cookie
 * the browser sends by itself (ADR 0011) — this code never sees a token.
 * Mutations carry `Origin` (browsers add it to every POST), which the server's CSRF guard checks.
 * Errors always have the shape of spec.md §3: { error: { code, message }, requestId, processId }.
 */

/** The product a plan sells and a key unlocks; key prefix EN- / RE-. */
export type Tier = 'ENGINE' | 'READY_ENGINE';

export interface Plan {
  id: string;
  name: string;
  tier: Tier;
  kind: 'SUBSCRIPTION' | 'LIFETIME';
  /** COMING_SOON plans are shown but cannot be ordered. */
  status: 'ON_SALE' | 'COMING_SOON';
  /** `null` for a lifetime plan. */
  durationDays: number | null;
  /** `null` while the plan is not on sale. */
  priceCents: number | null;
}

export interface User {
  id: string;
  email: string;
  role: 'USER' | 'ADMIN';
  createdAt: string;
}

export interface SignedIn {
  user: User;
  expiresAt: string;
}

export interface Order {
  id: string;
  planId: string;
  status: 'PENDING' | 'PAID' | 'FAILED';
  amountCents: number;
  processId: string;
  createdAt: string;
  paidAt: string | null;
  licenseKey: string | null;
  /** Ready model of a Ready Engine order (OW, RW, AL); `null` for Engine. */
  model: string | null;
  /** GET /orders/:id only: the crypto invoice to show while the order is PENDING. */
  crypto?: CryptoInvoice | null;
}

export interface License {
  id: string;
  key: string;
  status: 'UNACTIVATED' | 'ACTIVE' | 'BANNED' | 'EXPIRED';
  tier: Tier;
  /** Ready model the key brings (its prefix); `null` for Engine and admin-issued keys. */
  model: string | null;
  hwid: string | null;
  durationDays: number;
  activatedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

// --- admin (role ADMIN; the server checks it on every call) ---

/** A license in the admin registry, with its owner's email (`null` = not given to anyone). */
export interface AdminLicense extends License {
  ownerEmail: string | null;
}

export interface AdminOrder extends Order {
  ownerEmail: string;
  /** Sum of crypto (and card) receipts on the order's invoices. */
  cryptoReceived: string;
}

export interface AdminInvoice {
  id: string;
  /** Network id (trc20_usdt…) or `card`. */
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

export interface AdminOrderDetails extends AdminOrder {
  license: License | null;
  invoices: AdminInvoice[];
}

export interface AdminUser {
  id: string;
  email: string;
  role: 'USER' | 'ADMIN';
  createdAt: string;
  licenseCount: number;
}

/** Money received that must be refunded by hand. */
export interface ExtraPayment {
  invoiceId: string;
  orderId: string;
  orderStatus: string;
  ownerEmail: string;
  method: string;
  address: string;
  amountDue: string;
  received: string;
  /** Still to refund. */
  extra: string;
  refunded: string;
  /** `true`: the overpayment on the invoice that paid the order; `false`: all of it. */
  paidOrder: boolean;
  txids: string[];
  lastReceivedAt: string;
}

/** `?a=1&b=2` from the set values only. */
function query(params: Record<string, string | undefined>): string {
  const set = Object.entries(params).filter(
    (e): e is [string, string] => e[1] !== undefined && e[1] !== '',
  );
  return set.length === 0 ? '' : `?${new URLSearchParams(set).toString()}`;
}

/** A stablecoin network the buyer can pay on, e.g. { id: 'trc20_usdt', network: 'TRC20', token: 'USDT' }. */
export interface CryptoMethod {
  id: string;
  network: string;
  token: string;
}

/** What the order page offers: card first, then the crypto networks. */
export interface PaymentMethods {
  card: boolean;
  crypto: CryptoMethod[];
}

/** One card service for an order, at its own price (USD). */
export interface CardOption {
  provider: string;
  name: string;
  amount: string;
}

/** The chosen card service's page for one order, and its invoice (method `card`, amount in USD). */
export interface CardPayment {
  url: string;
  invoice: CryptoInvoice;
}

/** Where and how much to send for one order on one network; `card` = a card payment. */
export interface CryptoInvoice {
  id: string;
  orderId: string;
  method: string;
  /** Exact amount, decimal string in the token. */
  amount: string;
  address: string;
  /** AWAITING: pay `amount`; PARTIAL: send `remaining` to the same address; EXPIRED: choose again. */
  status: 'AWAITING' | 'PARTIAL' | 'EXPIRED';
  received: string;
  remaining: string;
  /** From the server's clock; `null` once money arrived (the invoice no longer expires). */
  secondsLeft: number | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface ConfigSummary {
  name: string;
  updatedAt: string;
}

export interface Config extends ConfigSummary {
  payload: unknown;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId: string | null,
    /** Field-level problems of a 400 VALIDATION_ERROR: [{ path, message }]. */
    readonly details: { path: string; message: string }[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
}

function isErrorBody(
  value: unknown,
): value is { error: { code: string; message: string; details?: unknown }; requestId?: string } {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const error: unknown = value.error;
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...opts.headers };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';

  const res = await fetch(`/api/v1${path}`, {
    method: opts.method ?? 'GET',
    headers,
    credentials: 'same-origin',
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  if (res.status === 204) return undefined as T;

  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    if (isErrorBody(data)) {
      const details = Array.isArray(data.error.details)
        ? (data.error.details as { path: string; message: string }[])
        : [];
      throw new ApiError(
        res.status,
        data.error.code,
        data.error.message,
        data.requestId ?? null,
        details,
      );
    }
    throw new ApiError(res.status, 'INTERNAL', `HTTP ${res.status}`, null);
  }
  return data as T;
}

export const api = {
  plans: (): Promise<Plan[]> => request('/plans'),
  /** Emails a 6-digit code and a sign-in link; the account is created on the first sign-in. */
  requestCode: (email: string): Promise<{ expiresAt: string }> =>
    request('/auth/code', { method: 'POST', body: { email } }),
  verifyCode: (email: string, code: string): Promise<SignedIn> =>
    request('/auth/code/verify', { method: 'POST', body: { email, code } }),
  verifyLink: (token: string): Promise<SignedIn> =>
    request('/auth/link/verify', { method: 'POST', body: { token } }),
  logout: (): Promise<void> => request('/auth/logout', { method: 'POST' }),
  me: (): Promise<User> => request('/auth/me'),
  paymentMethods: (): Promise<PaymentMethods> => request('/payments/methods'),
  /** Card services for the order, cheapest first. */
  cardOptions: (orderId: string): Promise<CardOption[]> =>
    request(`/orders/${orderId}/card-providers`),
  /** Same order → the same card invoice, priced for the chosen service. */
  cardPayment: (orderId: string, provider: string): Promise<CardPayment> =>
    request(`/orders/${orderId}/card`, { method: 'POST', body: { provider } }),
  /** Same order and network → the same address and amount. */
  cryptoInvoice: (orderId: string, method: string): Promise<CryptoInvoice> =>
    request(`/orders/${orderId}/crypto`, { method: 'POST', body: { method } }),
  /** `model`: the ready model for a Ready Engine plan; Engine takes none. */
  createOrder: (planId: string, idempotencyKey: string, model: string | null): Promise<Order> =>
    request('/orders', {
      method: 'POST',
      body: model === null ? { planId } : { planId, model },
      headers: { 'idempotency-key': idempotencyKey },
    }),
  order: (id: string): Promise<Order> => request(`/orders/${id}`),
  admin: {
    orders: (f: { key?: string; email?: string; status?: string }): Promise<AdminOrder[]> =>
      request(`/admin/orders${query({ ...f, limit: '50' })}`),
    order: (id: string): Promise<AdminOrderDetails> => request(`/admin/orders/${id}`),
    licenses: (f: { email?: string; status?: string }): Promise<AdminLicense[]> =>
      request(`/admin/licenses${query({ ...f, limit: '50' })}`),
    ban: (id: string): Promise<License> => request(`/admin/licenses/${id}/ban`, { method: 'POST' }),
    resetHwid: (id: string): Promise<License> =>
      request(`/admin/licenses/${id}/reset-hwid`, { method: 'POST' }),
    users: (email: string): Promise<AdminUser[]> => request(`/admin/users${query({ email })}`),
    issue: (body: {
      userId: string | null;
      tier: Tier;
      model: string | null;
      durationDays: number;
    }): Promise<License> => request('/admin/licenses', { method: 'POST', body }),
    /** Up to 100 keys without an owner at once. */
    issueBatch: (body: {
      count: number;
      tier: Tier;
      model: string | null;
      durationDays: number;
    }): Promise<License[]> => request('/admin/licenses/batch', { method: 'POST', body }),
    extra: (minExtra: string): Promise<ExtraPayment[]> =>
      request(`/admin/payments/extra${query({ minExtra, limit: '100' })}`),
    refund: (
      invoiceId: string,
      body: { amount: string | null; note: string | null },
    ): Promise<unknown> =>
      request(`/admin/payments/extra/${invoiceId}/refund`, { method: 'POST', body }),
  },
  licenses: (): Promise<License[]> => request('/licenses'),
  configs: (): Promise<ConfigSummary[]> => request('/configs'),
  config: (name: string): Promise<Config> => request(`/configs/${encodeURIComponent(name)}`),
  saveConfig: (name: string, payload: unknown): Promise<Config> =>
    request(`/configs/${encodeURIComponent(name)}`, { method: 'PUT', body: { payload } }),
  deleteConfig: (name: string): Promise<void> =>
    request(`/configs/${encodeURIComponent(name)}`, { method: 'DELETE' }),
};

/** Message for the user in the current language (i18n `t.errors`); the server message otherwise. */
export function describeError(error: unknown, messages: Record<string, string>): string {
  if (!(error instanceof ApiError)) return messages['offline'] ?? 'Network error';
  return messages[error.code] ?? error.message;
}
