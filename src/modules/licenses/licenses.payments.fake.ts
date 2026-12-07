import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CARD_COINS,
  CRYPTO_METHODS,
  parseQuery,
  type CallbackVerdict,
  type CardCheckout,
  type CryptoDeposit,
  type CryptoMethod,
  type PaymentProvider,
} from './licenses.payments.js';

/**
 * Development and test stand-in for the payment provider: deposit addresses are fake and the
 * callback is signed with HMAC-SHA256(secret, raw query) instead of the provider's RSA key.
 * Refused when NODE_ENV=production (config.ts): a buyer must never be shown a fake address.
 */

export const FAKE_NETWORK_FEE_CENTS = 1;

export function fakeAddress(invoiceId: string): string {
  return `FAKE-${invoiceId}`;
}

/** Signature of a fake callback (tests, `npm run dev:pay`). */
export function signFakeCallback(secret: string, rawQuery: string): string {
  return createHmac('sha256', secret).update(rawQuery).digest('hex');
}

export function createFakePaymentProvider(secret: string): PaymentProvider {
  return {
    cryptoFeeRate: 0.01,

    cryptoMethods(): readonly CryptoMethod[] {
      return CRYPTO_METHODS;
    },

    async createDeposit(invoiceId): Promise<CryptoDeposit> {
      return {
        addressIn: fakeAddress(invoiceId),
        ipnToken: `fake-${invoiceId}`,
        networkFeeCents: FAKE_NETWORK_FEE_CENTS,
      };
    },

    async networkFeeCents(): Promise<number> {
      return FAKE_NETWORK_FEE_CENTS;
    },

    cardAvailable(): boolean {
      return true;
    },

    async createCardCheckout({ invoiceId }): Promise<CardCheckout> {
      // No page to send the buyer to: the order page shows the dev:pay-crypto command instead.
      return {
        addressIn: fakeAddress(invoiceId),
        ipnToken: `fake-${invoiceId}`,
        url: `https://checkout.invalid/pay?invoice=${invoiceId}`,
      };
    },

    async verifyCallback({ rawQuery, signature }): Promise<CallbackVerdict> {
      const query = rawQuery.replace(/^\?/, '');
      const expected = Buffer.from(signFakeCallback(secret, query));
      const given = Buffer.from(signature ?? '');
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
        return { kind: 'REJECTED', reason: 'signature_mismatch' };
      }
      const params = parseQuery(query);
      if ((params.get('pending') ?? '0') !== '0') return { kind: 'PENDING' };
      const coin = params.get('coin') ?? '';
      const known = CRYPTO_METHODS.some((m) => m === coin) || CARD_COINS.includes(coin);
      const txid = params.get('txid_in') ?? '';
      const valueCoin = params.get('value_coin') ?? '';
      const invoiceId = params.get('invoice') ?? '';
      if (!known || txid === '' || invoiceId === '' || !/^\d+(\.\d+)?$/.test(valueCoin)) {
        return { kind: 'REJECTED', reason: 'payment_data_missing' };
      }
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
}
