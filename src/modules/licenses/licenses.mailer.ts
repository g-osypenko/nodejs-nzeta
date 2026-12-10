import type { LicenseTier } from '../../shared/db/rows.js';
import { logger } from '../../shared/logger.js';
import type { MailTransport } from '../../shared/mail.js';
import { centsToDecimal } from '../../shared/money.js';
import { CARD_METHOD } from './licenses.payments.js';
import type { PurchaseReceipt } from './licenses.repository.js';

/**
 * Letters with a key: after a paid order (the key and the email it was bought for) and when the
 * admin issues a key to an account. Sent by Brevo (MAILER=brevo), written to the log in
 * development, kept in an in-process outbox in tests.
 */
export interface PurchaseMailer {
  sendPurchase(receipt: PurchaseReceipt): Promise<void>;
  sendIssued(key: IssuedKey): Promise<void>;
}

/** A key the admin issued to an account (support, a replacement, a gift). */
export interface IssuedKey {
  email: string;
  licenseKey: string;
  tier: LicenseTier;
  durationDays: number;
}

export interface IssuedKeyLetter {
  to: string;
  subject: string;
  text: string;
  key: IssuedKey;
}

export interface PurchaseLetter {
  to: string;
  subject: string;
  text: string;
  receipt: PurchaseReceipt;
}

export interface PurchaseLinks {
  /** Public origin of the site: the letter links to the buyer's licenses page. */
  appBaseUrl: string;
  supportUrl: string;
}

const NETWORKS: Record<string, string> = {
  trc20_usdt: 'TRON (TRC-20)',
  bep20_usdt: 'BNB Chain (BEP-20)',
  bep20_usdc: 'BNB Chain (BEP-20)',
  polygon_usdt: 'Polygon',
  polygon_usdc: 'Polygon',
  sol_usdt: 'Solana',
  sol_usdc: 'Solana',
  ton_usdt: 'TON',
};

/** "sol_usdc" → "USDC": the token part of a provider coin id. */
const tokenOf = (method: string): string => (method.split('_')[1] ?? 'usdt').toUpperCase();

/** The loader's download (GET /download → the current loader, docs/product/loader-contract.md). */
export const loaderUrl = (links: PurchaseLinks): string => `${links.appBaseUrl}/download`;

const PRODUCT_EN: Record<LicenseTier, string> = {
  ENGINE: 'Engine (your own models)',
  READY_ENGINE: 'Ready Engine (every ready model)',
};
const PRODUCT_UK: Record<LicenseTier, string> = {
  ENGINE: 'Engine (власні моделі)',
  READY_ENGINE: 'Ready Engine (усі готові моделі)',
};

/** "2026-12-07 12:00 UTC": buyers are everywhere, the letter does not guess a time zone. */
const utc = (d: Date): string => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** Plain-text letter, English then Ukrainian (the site's two languages). */
export function purchaseLetter(receipt: PurchaseReceipt, links: PurchaseLinks): PurchaseLetter {
  const r = receipt;
  const licensesUrl = `${links.appBaseUrl}/licenses`;
  // A card payment reaches us after the provider's fee: the buyer was charged the amount due.
  const card = r.crypto?.method === CARD_METHOD;
  const paidCrypto = r.crypto
    ? `${r.crypto.received} ${tokenOf(r.crypto.method)}, ${NETWORKS[r.crypto.method] ?? r.crypto.method}`
    : `$${centsToDecimal(r.priceCents)}`;
  const paidEn = card ? `$${r.crypto?.amountDue ?? ''} by card` : paidCrypto;
  const paidUk = card ? `$${r.crypto?.amountDue ?? ''} карткою` : paidCrypto;
  const termEn =
    r.durationDays === null
      ? 'lifetime'
      : `${r.durationDays} days, counted from the first activation in the loader`;
  const termUk =
    r.durationDays === null
      ? 'безстроково'
      : `${r.durationDays} днів, відлік від першої активації в лоадері`;
  const text = [
    'Thank you for your purchase!',
    '',
    `License key: ${r.licenseKey}`,
    `Bought for: ${r.email}`,
    `Plan: ${r.planName} (${termEn})`,
    `Paid: ${paidEn}, ${utc(r.paidAt)}`,
    `Order: ${r.orderId}`,
    '',
    `1. Download the loader: ${loaderUrl(links)}`,
    '2. Run NeuralZeta_Loader.exe and enter the key: it installs and starts the program.',
    '',
    `Your keys are always on the site: ${licensesUrl}`,
    `Support: ${links.supportUrl}`,
    '',
    '---',
    '',
    'Дякуємо за покупку!',
    '',
    `Ключ ліцензії: ${r.licenseKey}`,
    `Куплено на пошту: ${r.email}`,
    `Тариф: ${r.planName} (${termUk})`,
    `Оплачено: ${paidUk}, ${utc(r.paidAt)}`,
    `Замовлення: ${r.orderId}`,
    '',
    `1. Завантажте лоадер: ${loaderUrl(links)}`,
    '2. Запустіть NeuralZeta_Loader.exe і введіть ключ: він встановить і запустить програму.',
    '',
    `Ваші ключі завжди є на сайті: ${licensesUrl}`,
    `Підтримка: ${links.supportUrl}`,
    '',
  ].join('\n');
  return { to: r.email, subject: 'nzeta: your license key / ваш ключ ліцензії', text, receipt };
}

/** Plain-text letter for a key the admin issued, English then Ukrainian. */
export function issuedKeyLetter(key: IssuedKey, links: PurchaseLinks): IssuedKeyLetter {
  const k = key;
  const text = [
    'A license key has been issued to you.',
    '',
    `License key: ${k.licenseKey}`,
    `Product: ${PRODUCT_EN[k.tier]}`,
    `Term: ${k.durationDays} days, counted from the first activation in the loader`,
    '',
    `1. Download the loader: ${loaderUrl(links)}`,
    '2. Run NeuralZeta_Loader.exe and enter the key: it installs and starts the program.',
    '',
    `Your keys are always on the site: ${links.appBaseUrl}/licenses`,
    `Support: ${links.supportUrl}`,
    '',
    '---',
    '',
    'Вам видано ключ ліцензії.',
    '',
    `Ключ ліцензії: ${k.licenseKey}`,
    `Продукт: ${PRODUCT_UK[k.tier]}`,
    `Строк: ${k.durationDays} днів, відлік від першої активації в лоадері`,
    '',
    `1. Завантажте лоадер: ${loaderUrl(links)}`,
    '2. Запустіть NeuralZeta_Loader.exe і введіть ключ: він встановить і запустить програму.',
    '',
    `Ваші ключі завжди є на сайті: ${links.appBaseUrl}/licenses`,
    `Підтримка: ${links.supportUrl}`,
    '',
  ].join('\n');
  return { to: k.email, subject: 'nzeta: your license key / ваш ключ ліцензії', text, key };
}

/** Production: the letter goes out through the mail transport (Brevo). */
export function createTransportPurchaseMailer(
  transport: MailTransport,
  links: PurchaseLinks,
): PurchaseMailer {
  return {
    async sendPurchase(receipt): Promise<void> {
      const { to, subject, text } = purchaseLetter(receipt, links);
      await transport.send({ to, subject, text });
    },
    async sendIssued(key): Promise<void> {
      const { to, subject, text } = issuedKeyLetter(key, links);
      await transport.send({ to, subject, text });
    },
  };
}

/** Development: the letter is a log line. */
export function createConsolePurchaseMailer(links: PurchaseLinks): PurchaseMailer {
  return {
    async sendPurchase(receipt): Promise<void> {
      const letter = purchaseLetter(receipt, links);
      logger.info(
        { mailTo: letter.to, subject: letter.subject, text: letter.text },
        'purchase email (console mailer, not sent)',
      );
    },
    async sendIssued(key): Promise<void> {
      const letter = issuedKeyLetter(key, links);
      logger.info(
        { mailTo: letter.to, subject: letter.subject, text: letter.text },
        'issued key email (console mailer, not sent)',
      );
    },
  };
}

/** Tests and smoke: letters are kept in memory. */
export function createMemoryPurchaseMailer(links: PurchaseLinks): {
  mailer: PurchaseMailer;
  outbox: PurchaseLetter[];
  issued: IssuedKeyLetter[];
} {
  const outbox: PurchaseLetter[] = [];
  const issued: IssuedKeyLetter[] = [];
  return {
    outbox,
    issued,
    mailer: {
      async sendPurchase(receipt): Promise<void> {
        outbox.push(purchaseLetter(receipt, links));
      },
      async sendIssued(key): Promise<void> {
        issued.push(issuedKeyLetter(key, links));
      },
    },
  };
}
