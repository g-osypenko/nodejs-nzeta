/**
 * Port of the crypto payment provider (docs/product/payments.md). The licenses service knows only
 * this interface; the composition root picks PayGate.to or the fake one for development and tests.
 */

/**
 * Stablecoin networks offered to buyers, in display order (provider coin ids). A method is shown
 * only when its address family has a payout wallet (PayGate: EVM 0x… serves BEP20 and Polygon,
 * TRON T…, Solana base58, TON UQ…).
 */
export const CRYPTO_METHODS = [
  'trc20_usdt',
  'bep20_usdt',
  'bep20_usdc',
  'polygon_usdt',
  'polygon_usdc',
  'sol_usdt',
  'sol_usdc',
  'ton_usdt',
] as const;
export type CryptoMethod = (typeof CRYPTO_METHODS)[number];

export function isCryptoMethod(value: string): value is CryptoMethod {
  return (CRYPTO_METHODS as readonly string[]).includes(value);
}

/**
 * Card payment: the buyer pays on the provider's hosted page and the money reaches us as a
 * stablecoin on Polygon. Stored as an invoice with this method, next to the crypto ones.
 */
export const CARD_METHOD = 'card';
/** Coins a card payment arrives in (PayGate.to: USDC, sometimes USDT, on Polygon). */
export const CARD_COINS: readonly string[] = ['polygon_usdc', 'polygon_usdt'];

/**
 * One card payment service the buyer can choose (PayGate.to: Stripe, Apple Pay, MoonPay…). Each
 * has its own gateway fee and minimum, so each gets its own price.
 */
export interface CardProvider {
  id: string;
  name: string;
  /** Share the gateway keeps on this route, e.g. 0.05; the card service's own fee comes on top. */
  feeRate: number;
  /** Smallest payment the service accepts, in USD. */
  minimumUsd: number;
}

/** The provider's checkout for one card invoice. */
export interface CardCheckout {
  /** Deposit address of the invoice on Polygon: the callback names it in address_in. */
  addressIn: string;
  ipnToken: string;
  /** Hosted payment page to send the buyer to. */
  url: string;
}

/** A fresh deposit address for one invoice. */
export interface CryptoDeposit {
  addressIn: string;
  /** Provider reference for occasional status checks. */
  ipnToken: string;
  /** Estimated network fee of forwarding the payment to us, in US cents (rounded up). */
  networkFeeCents: number;
}

/** A provider callback whose signature, order token and payout checked out. */
export interface VerifiedCryptoPayment {
  kind: 'CONFIRMED';
  invoiceId: string;
  /** Transaction that paid the deposit address: each one is credited once. */
  txid: string;
  /** Provider coin id, e.g. trc20_usdt; a card payment arrives as one of CARD_COINS. */
  coin: string;
  addressIn: string;
  /** Amount the buyer sent, decimal string. */
  valueCoin: string;
}

export type CallbackVerdict =
  | VerifiedCryptoPayment
  /** Seen on chain but not confirmed yet: acknowledge, do not credit. */
  | { kind: 'PENDING' }
  /** Not from the provider, or not for us: never credit. `reason` goes to the log only. */
  | { kind: 'REJECTED'; reason: string };

/** The callback request exactly as received: the signature covers the raw query string. */
export interface RawCallback {
  rawQuery: string;
  signature: string | undefined;
  keyId: string | undefined;
}

export interface PaymentProvider {
  /** Methods this deployment accepts (a payout wallet is configured for them). */
  cryptoMethods(): readonly CryptoMethod[];
  /** Share the provider keeps from every crypto payment, e.g. 0.01; the buyer pays it on top. */
  readonly cryptoFeeRate: number;
  /** @throws AppError PAYMENTS_UNAVAILABLE when the provider cannot be reached */
  createDeposit(invoiceId: string, method: CryptoMethod): Promise<CryptoDeposit>;
  /**
   * Current estimate of the network fee for forwarding a payment to us, in US cents (rounded up):
   * a renewed invoice gets a fresh quote for the same address.
   * @throws AppError PAYMENTS_UNAVAILABLE
   */
  networkFeeCents(method: CryptoMethod): Promise<number>;
  /** Card payments are configured (a checkout domain and a Polygon payout wallet). */
  cardAvailable(): boolean;
  /**
   * Card services that take payments right now, with their fees and minimums.
   * @throws AppError PAYMENTS_UNAVAILABLE
   */
  cardProviders(): Promise<CardProvider[]>;
  /**
   * The chosen card service's page for one invoice. The same invoice always gets the same deposit address,
   * so calling it again (the buyer comes back to pay) is safe.
   * @throws AppError PAYMENTS_UNAVAILABLE
   */
  createCardCheckout(input: {
    invoiceId: string;
    /** What the buyer is charged, USD decimal string, e.g. "12.23". */
    amountUsd: string;
    /** The buyer's email: the card provider asks for it. */
    email: string;
    /** Card service id, one of cardProviders(). */
    provider: string;
  }): Promise<CardCheckout>;
  verifyCallback(callback: RawCallback): Promise<CallbackVerdict>;
}

/** Callback query parameters a provider owns; ours must not reuse them (PayGate.to list). */
export const PROVIDER_PARAMS = [
  'value_coin',
  'coin',
  'txid_in',
  'txid_out',
  'address_in',
  'value_forwarded_coin',
  'address_out',
  'pending',
] as const;

/** Raw query → params. "+" is a space; a repeated name keeps its LAST value (the provider's). */
export function parseQuery(rawQuery: string): Map<string, string> {
  const params = new Map<string, string>();
  for (const pair of rawQuery.replace(/^\?/, '').split('&')) {
    if (pair === '') continue;
    const eq = pair.indexOf('=');
    const decode = (part: string): string => {
      const text = part.replace(/\+/g, ' ');
      try {
        return decodeURIComponent(text);
      } catch {
        return text;
      }
    };
    params.set(
      decode(eq === -1 ? pair : pair.slice(0, eq)),
      eq === -1 ? '' : decode(pair.slice(eq + 1)),
    );
  }
  return params;
}
