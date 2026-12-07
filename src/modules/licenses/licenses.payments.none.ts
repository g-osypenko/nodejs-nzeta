import { AppError } from '../../shared/errors.js';
import type {
  CallbackVerdict,
  CardCheckout,
  CardProvider,
  CryptoDeposit,
  PaymentProvider,
} from './licenses.payments.js';

/**
 * No payment provider (PAYMENTS_PROVIDER=none): the site runs and shows plans, but offers no way
 * to pay. For a production image before PayGate is configured (CI container check, first start on
 * a server). Every callback is rejected: nothing can be credited.
 */
export function createDisabledPaymentProvider(): PaymentProvider {
  return {
    cryptoFeeRate: 0,
    cryptoMethods: () => [],
    async createDeposit(): Promise<CryptoDeposit> {
      throw new AppError('PAYMENTS_UNAVAILABLE', 'Payments are switched off');
    },
    async networkFeeCents(): Promise<number> {
      throw new AppError('PAYMENTS_UNAVAILABLE', 'Payments are switched off');
    },
    cardAvailable: () => false,
    async cardProviders(): Promise<CardProvider[]> {
      return [];
    },
    async createCardCheckout(): Promise<CardCheckout> {
      throw new AppError('PAYMENTS_UNAVAILABLE', 'Payments are switched off');
    },
    async verifyCallback(): Promise<CallbackVerdict> {
      return { kind: 'REJECTED', reason: 'payments are switched off' };
    },
  };
}
