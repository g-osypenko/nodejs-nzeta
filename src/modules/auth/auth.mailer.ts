import type { Mailer } from '@lch/auth-core';
import { logger } from '../../shared/logger.js';
import type { MailTransport, OutgoingLetter } from '../../shared/mail.js';

/**
 * Delivery of the sign-in email (ADR 0011): sent by Brevo (MAILER=brevo, docs/product/mail.md),
 * written to the log in development, kept in an in-process outbox in tests.
 */

export interface SentMail {
  to: string;
  code: string;
  link: string;
  expiresAt: Date;
}

/** The link of the letter opens the SPA, which POSTs the token; `#` keeps it out of server logs. */
export function signInLink(appBaseUrl: string, token: string): string {
  return `${appBaseUrl}/login/verify#token=${encodeURIComponent(token)}`;
}

type LoginCodeMessage = Parameters<Mailer['sendLoginCode']>[0];

/** "123456" → "123 456": easier to read and type from a phone. */
const spaced = (code: string): string => code.replace(/^(\d{3})(\d+)$/, '$1 $2');

/** Plain-text letter, English then Ukrainian (the site's two languages). */
export function signInLetter(
  appBaseUrl: string,
  message: LoginCodeMessage,
  now: number = Date.now(),
): OutgoingLetter {
  const link = signInLink(appBaseUrl, message.linkToken);
  const minutes = Math.max(1, Math.round((message.expiresAt.getTime() - now) / 60_000));
  const text = [
    `Your sign-in code: ${spaced(message.code)}`,
    '',
    `Or open this link in the same browser: ${link}`,
    '',
    `The code and the link work for ${minutes} minutes and only once.`,
    'If you did not try to sign in, ignore this letter: nobody can sign in without the code.',
    '',
    '---',
    '',
    `Ваш код для входу: ${spaced(message.code)}`,
    '',
    `Або відкрийте посилання в тому самому браузері: ${link}`,
    '',
    `Код і посилання діють ${minutes} хв і лише один раз.`,
    'Якщо ви не входили, просто проігноруйте лист: без коду ніхто не увійде.',
    '',
  ].join('\n');
  return {
    to: message.email,
    subject: `${message.code} — neuzeta sign-in code / код для входу`,
    text,
  };
}

/** Production: the letter goes out through the mail transport (Brevo). */
export function createTransportMailer(transport: MailTransport, appBaseUrl: string): Mailer {
  return {
    async sendLoginCode(message): Promise<void> {
      await transport.send(signInLetter(appBaseUrl, message));
    },
  };
}

/** Development: the letter is a log line — the code is read from the terminal. */
export function createConsoleMailer(appBaseUrl: string): Mailer {
  return {
    async sendLoginCode({ email, code, linkToken, expiresAt }): Promise<void> {
      logger.info(
        {
          mailTo: email,
          code,
          link: signInLink(appBaseUrl, linkToken),
          expiresAt: expiresAt.toISOString(),
        },
        'sign-in email (console mailer, not sent)',
      );
    },
  };
}

/** Tests and smoke: letters are kept in memory so a scenario can read the code it was sent. */
export function createMemoryMailer(appBaseUrl: string): { mailer: Mailer; outbox: SentMail[] } {
  const outbox: SentMail[] = [];
  return {
    outbox,
    mailer: {
      async sendLoginCode({ email, code, linkToken, expiresAt }): Promise<void> {
        outbox.push({ to: email, code, link: signInLink(appBaseUrl, linkToken), expiresAt });
      },
    },
  };
}
