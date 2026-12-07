import { createHmac, createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import { AppError } from '../../shared/errors.js';
import { logger } from '../../shared/logger.js';
import {
  CARD_COINS,
  CRYPTO_METHODS,
  parseQuery,
  type CallbackVerdict,
  type CardCheckout,
  type CardProvider,
  type CryptoDeposit,
  type CryptoMethod,
  type PaymentProvider,
  type RawCallback,
} from './licenses.payments.js';

/**
 * PayGate.to adapter (docs/product/payments.md). Written against the official Node SDK
 * (github.com/paygate-to/paygate-node 2.0.0, src/crypto.ts and src/callback.ts) without adding it as
 * a dependency: two GET endpoints and one RSA check.
 *
 * - Deposit: GET https://{apiDomain}/crypto/{chain}/{ticker}/wallet.php?address=…&callback=…
 * - Fee:     GET https://{apiDomain}/crypto/{chain}/{ticker}/fees.php → estimated_cost_currency.USD
 * - Card:    GET https://{apiDomain}/control/provider-status → card services with their fees and
 *   minimums; GET https://{apiDomain}/control/wallet.php?address=…&callback=… (src/card.ts), then
 *   the buyer goes straight to the chosen service: https://{checkoutDomain}/process-payment.php
 *   ?address=…&amount=…&provider=…&email=…&currency=USD. The money arrives as USDC on Polygon to
 *   the EVM wallet, after the card service's fee.
 * - Callback: GET {callbackUrl}?invoice=…&token=…&value_coin=…&coin=…&txid_in=…&address_in=…
 *   signed with RSA-SHA256 over "{callbackUrl}?{raw query}" (headers X-PayGate-Signature,
 *   X-PayGate-Key-Id). The token (HMAC of the invoice id) proves our server issued that callback URL;
 *   address_out proves the money reached OUR wallet, not a wallet someone else registered.
 */

/** PayGate.to's published callback key "v1" (https://paygate.to/docs/paygate_callback_public.pem). */
export const PAYGATE_CALLBACK_KEY_V1 =
  '-----BEGIN PUBLIC KEY-----\n' +
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsSTZxO5ze2B2QdkfYUuI\n' +
  '1KgBKcwuKfYq35ktaJFH0m3EfUQhn+6qgTsYHedF/49uFm6UP20tm3/mhwVfcTIa\n' +
  'vdfZhBtcQhyRAa4RDvHlrobZ0y/no99uPqOMLwOCgSRE6LPOpz2hOBM0/p1MX9UV\n' +
  'NiR7XuWDP+JPWEaI0agBK0hEzaEC1foyHv+QgjrM4Mt/1oXl0PDFbP5hVIg6rc7j\n' +
  'q8c4+cyC/iEPWraWnFipBDHA01svSkUoAB8WxlFDwaJ2dh5k1hRlYH2fbZOaGqIh\n' +
  'g1Vxb9qrSEEAZh/PxAtK7NkksvxyPa5eRQpCAyO7LJ2xKOuZ8iFJnI4+iJ76IHRR\n' +
  'TwIDAQAB\n' +
  '-----END PUBLIC KEY-----\n';

/**
 * Payout wallets by address family: EVM (0x…) serves BEP20 and Polygon, TRON T…, Solana base58,
 * TON UQ…/EQ….
 */
export interface PayGateWallets {
  evm?: string | undefined;
  tron?: string | undefined;
  sol?: string | undefined;
  ton?: string | undefined;
}

export interface PayGateDeps {
  /** Dedicated endpoint, e.g. api-myshop-….paygate.to (the shared api.paygate.to is closed). */
  apiDomain: string;
  /** Our public callback endpoint, registered with every deposit; scheme, host and path only. */
  callbackUrl: string;
  /** ≥ 32 chars: signs the invoice id in the callback URL. */
  callbackSecret: string;
  wallets: PayGateWallets;
  /**
   * Host of the hosted payment pages (card): our own domain in front of the endpoint. Without it,
   * or without an EVM wallet, card payments are off.
   */
  checkoutDomain?: string | undefined;
  /** Key id → PEM; default the published "v1". Tests pass their own key pair. */
  publicKeys?: Record<string, string>;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Clock for the card services cache; tests pass their own. */
  now?: () => number;
}

const FAMILY: Record<CryptoMethod, keyof PayGateWallets> = {
  trc20_usdt: 'tron',
  bep20_usdt: 'evm',
  bep20_usdc: 'evm',
  polygon_usdt: 'evm',
  polygon_usdc: 'evm',
  sol_usdt: 'sol',
  sol_usdc: 'sol',
  ton_usdt: 'ton',
};

/** PayGate keeps 1 % of every crypto payment (paygate.to/fees, December 2026). */
const PAYGATE_CRYPTO_FEE = 0.01;
/** The SDK's rule: what reached our wallet must be at least 90 % of what was forwarded. */
const MIN_PAYOUT_SHARE = 0.9;

/** The card services list changes rarely: asked again after 10 minutes. */
const CARD_PROVIDERS_TTL_MS = 10 * 60_000;
/**
 * Minimum in USD per unit of the currency a service states its minimum in. Rounded up (EUR, GBP) so
 * a price that clears it surely clears the real minimum; a currency not listed hides the service.
 */
const MINIMUM_IN_USD: Record<string, number> = { USD: 1, EUR: 1.2, GBP: 1.4, CAD: 1 };

/**
 * control/provider-status → services that are "active" ("unstable" ones are hidden), with the
 * gateway's share parsed from "5% + Provider". An entry that does not fit is skipped, not guessed.
 */
export function parseCardProviders(data: Record<string, unknown>): CardProvider[] {
  const list: unknown[] = Array.isArray(data['providers']) ? data['providers'] : [];
  const result: CardProvider[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    const id = p['id'];
    const name = p['provider_name'];
    const fee = /^\s*(\d{1,2}(?:\.\d+)?)\s*%/.exec(String(p['fees']));
    const perUnit = MINIMUM_IN_USD[String(p['minimum_currency']).toUpperCase()];
    const minimum = Number(p['minimum_amount']);
    if (
      p['status'] !== 'active' ||
      typeof id !== 'string' ||
      !/^[a-z0-9_-]{1,32}$/i.test(id) ||
      typeof name !== 'string' ||
      name.trim() === '' ||
      fee?.[1] === undefined ||
      perUnit === undefined ||
      !Number.isFinite(minimum) ||
      minimum < 0
    ) {
      continue;
    }
    const feeRate = Number(fee[1]) / 100;
    if (feeRate >= 0.3) continue;
    result.push({
      id,
      name: name.trim().slice(0, 64),
      feeRate,
      minimumUsd: Math.ceil(minimum * perUnit * 100) / 100,
    });
  }
  return result;
}

/** "trc20_usdt" → "trc20/usdt": the form used in API paths. */
const coinPath = (method: CryptoMethod): string => method.replace('_', '/');

/** HMAC-SHA256 of the invoice id, hex; same derivation as the SDK's CallbackToken. */
export function callbackToken(secret: string, invoiceId: string): string {
  return createHmac('sha256', secret).update(`paygate-order:${invoiceId}`).digest('hex');
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Share of the forwarded amount that reached `wallet`, from the address_out JSON ({addr: share}). */
function payoutShare(addressOut: string | undefined, wallet: string): number {
  if (!addressOut) return 0;
  let parsed: unknown;
  try {
    parsed = JSON.parse(addressOut);
  } catch {
    return 0;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0;
  for (const [address, share] of Object.entries(parsed as Record<string, unknown>)) {
    if (address.toLowerCase() === wallet.toLowerCase()) {
      const value = Number(share);
      return Number.isFinite(value) ? value : 0;
    }
  }
  return 0;
}

export function createPayGateProvider(deps: PayGateDeps): PaymentProvider {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 15_000;
  const now = deps.now ?? Date.now;
  let cardProvidersCache: { at: number; list: CardProvider[] } | null = null;
  const callbackBase = deps.callbackUrl.replace(/[?#].*$/, '');
  const keys = new Map<string, KeyObject>(
    Object.entries(deps.publicKeys ?? { v1: PAYGATE_CALLBACK_KEY_V1 }).map(([id, pem]) => [
      id,
      createPublicKey(pem),
    ]),
  );
  const walletFor = (method: CryptoMethod): string | undefined => deps.wallets[FAMILY[method]];
  const cardWallet = deps.checkoutDomain === undefined ? undefined : deps.wallets.evm;
  /** Callback URL of one invoice: the token proves our server issued it (crypto and card alike). */
  const callbackFor = (invoiceId: string): string =>
    `${callbackBase}?invoice=${invoiceId}&token=${callbackToken(deps.callbackSecret, invoiceId)}`;

  async function get(
    path: string,
    query: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const qs = Object.entries(query)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    const url = `https://${deps.apiDomain}/${path}${qs ? `?${qs}` : ''}`;
    let status = 0;
    let body = '';
    try {
      const res = await doFetch(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = res.status;
      body = await res.text();
    } catch (err) {
      logger.error({ err, path }, 'paygate unreachable');
      throw new AppError('PAYMENTS_UNAVAILABLE', 'Payment provider is unreachable');
    }
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      data = null;
    }
    const record = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    const failed =
      status < 200 ||
      status >= 300 ||
      !record ||
      String(record['status']).toLowerCase() === 'error';
    if (failed) {
      // The body may echo the callback URL with its token: log the path and status only.
      logger.error({ path, status }, 'paygate request failed');
      throw new AppError('PAYMENTS_UNAVAILABLE', 'Payment provider rejected the request');
    }
    return record;
  }

  const provider: PaymentProvider = {
    cryptoFeeRate: PAYGATE_CRYPTO_FEE,

    cryptoMethods(): readonly CryptoMethod[] {
      return CRYPTO_METHODS.filter((m) => walletFor(m) !== undefined);
    },

    async createDeposit(invoiceId, method): Promise<CryptoDeposit> {
      const wallet = walletFor(method);
      if (wallet === undefined) throw new Error(`no payout wallet for ${method}`);
      const created = await get(`crypto/${coinPath(method)}/wallet.php`, {
        address: wallet,
        callback: callbackFor(invoiceId),
      });
      const addressIn = created['address_in'];
      if (typeof addressIn !== 'string' || addressIn === '') {
        logger.error({ method }, 'paygate returned no address_in');
        throw new AppError('PAYMENTS_UNAVAILABLE', 'Payment provider returned no address');
      }
      return {
        addressIn,
        ipnToken: typeof created['ipn_token'] === 'string' ? created['ipn_token'] : '',
        networkFeeCents: await provider.networkFeeCents(method),
      };
    },

    async networkFeeCents(method): Promise<number> {
      const fees = await get(`crypto/${coinPath(method)}/fees.php`, {});
      const fiat = fees['estimated_cost_currency'];
      const usd =
        fiat && typeof fiat === 'object' ? Number((fiat as Record<string, unknown>)['USD']) : NaN;
      if (!Number.isFinite(usd) || usd < 0) {
        throw new AppError('PAYMENTS_UNAVAILABLE', 'Payment provider returned no fee estimate');
      }
      return Math.ceil(usd * 100);
    },

    cardAvailable(): boolean {
      return cardWallet !== undefined;
    },

    async cardProviders(): Promise<CardProvider[]> {
      if (cardWallet === undefined) return [];
      const cached = cardProvidersCache;
      if (cached && now() - cached.at < CARD_PROVIDERS_TTL_MS) return cached.list;
      try {
        const list = parseCardProviders(await get('control/provider-status', {}));
        cardProvidersCache = { at: now(), list };
        return list;
      } catch (err) {
        // A stale list beats no card payments: fees and minimums change rarely.
        if (cached) {
          logger.warn({ ageMs: now() - cached.at }, 'paygate card services: using the last list');
          return cached.list;
        }
        throw err;
      }
    },

    async createCardCheckout({ invoiceId, amountUsd, email, provider }): Promise<CardCheckout> {
      if (cardWallet === undefined || deps.checkoutDomain === undefined) {
        throw new Error('card payments are not configured');
      }
      // The same callback URL always returns the same wallet: a repeat call is safe.
      const created = await get('control/wallet.php', {
        address: cardWallet,
        callback: callbackFor(invoiceId),
      });
      const link = created['address_in'];
      const polygon = created['polygon_address_in'];
      if (
        typeof link !== 'string' ||
        link === '' ||
        typeof polygon !== 'string' ||
        polygon === ''
      ) {
        logger.error({ invoiceId }, 'paygate returned no card wallet');
        throw new AppError('PAYMENTS_UNAVAILABLE', 'Payment provider returned no address');
      }
      // address_in comes percent-encoded already (SDK keepEncoded): pass it through as it is,
      // unless it holds anything but unreserved characters and %XX, which could add a parameter.
      const encodedLink = /^(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+$/.test(link)
        ? link
        : encodeURIComponent(link);
      const query = [
        `address=${encodedLink}`,
        `amount=${encodeURIComponent(amountUsd)}`,
        `provider=${encodeURIComponent(provider)}`,
        `email=${encodeURIComponent(email)}`,
        'currency=USD',
      ].join('&');
      return {
        addressIn: polygon,
        ipnToken: typeof created['ipn_token'] === 'string' ? created['ipn_token'] : '',
        url: `https://${deps.checkoutDomain}/process-payment.php?${query}`,
      };
    },

    async verifyCallback({ rawQuery, signature, keyId }: RawCallback): Promise<CallbackVerdict> {
      const reject = (reason: string): CallbackVerdict => ({ kind: 'REJECTED', reason });
      const sig = (signature ?? '').replace(/\s+/g, '');
      if (sig === '') return reject('signature_absent');
      const key = keys.get((keyId ?? '').trim() || 'v1');
      if (!key) return reject('unknown_key_id');
      const query = rawQuery.replace(/^\?/, '');
      const signed = query === '' ? callbackBase : `${callbackBase}?${query}`;
      let valid = false;
      try {
        valid = verify('sha256', Buffer.from(signed, 'utf8'), key, Buffer.from(sig, 'base64'));
      } catch {
        valid = false;
      }
      if (!valid) return reject('signature_mismatch');

      const params = parseQuery(query);
      const invoiceId = params.get('invoice') ?? '';
      const token = params.get('token') ?? '';
      if (invoiceId === '' || !sameText(token, callbackToken(deps.callbackSecret, invoiceId))) {
        return reject('order_token_mismatch');
      }
      const pending = params.get('pending');
      if (pending !== undefined && pending !== '' && pending !== '0') return { kind: 'PENDING' };

      const coin = (params.get('coin') ?? '').toLowerCase();
      const method = CRYPTO_METHODS.find((m) => m === coin);
      // A card payment arrives as USDC (or USDT) on Polygon to the EVM wallet.
      const wallet =
        method !== undefined
          ? walletFor(method)
          : CARD_COINS.includes(coin)
            ? cardWallet
            : undefined;
      if (wallet === undefined) return reject('unexpected_coin');
      if (payoutShare(params.get('address_out'), wallet) < MIN_PAYOUT_SHARE) {
        return reject('payout_not_to_our_wallet');
      }
      const txid = params.get('txid_in') ?? '';
      const valueCoin = params.get('value_coin') ?? '';
      if (txid === '' || !/^\d+(\.\d+)?$/.test(valueCoin)) return reject('payment_data_missing');
      return {
        kind: 'CONFIRMED',
        invoiceId,
        txid,
        coin,
        addressIn: params.get('address_in') ?? '',
        valueCoin,
      };
    },
  };
  return provider;
}
