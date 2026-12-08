import { AppError } from './errors.js';
import { logger } from './logger.js';

/**
 * Sending a plain-text letter. One transport serves both letters of the product: the sign-in code
 * (auth) and the key after a purchase (licenses); each module builds its own text.
 */
export interface MailTransport {
  send(letter: OutgoingLetter): Promise<void>;
}

export interface OutgoingLetter {
  to: string;
  subject: string;
  text: string;
}

export interface BrevoDeps {
  apiKey: string;
  /** A sender on the domain verified in Brevo (DKIM), e.g. no-reply@neuzeta.com. */
  from: { email: string; name: string };
  /** Where a buyer's reply goes; absent = to the sender. */
  replyTo?: string | undefined;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** Brevo transactional API (developers.brevo.com/reference/sendtransacemail, December 2026). */
export const BREVO_SEND_URL = 'https://api.brevo.com/v3/smtp/email';

/** A failed send: the buyer may ask again after this many seconds (the sign-in cooldown). */
const RETRY_AFTER_SECONDS = 60;

/**
 * Brevo over HTTPS (no SDK: one POST). 201 `{messageId}` = accepted; anything else, or no answer in
 * time, is `503 MAIL_UNAVAILABLE`. The log names Brevo's error code, never the letter (it carries the
 * sign-in code) or the key.
 */
export function createBrevoTransport(deps: BrevoDeps): MailTransport {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const unavailable = (): AppError =>
    new AppError(
      'MAIL_UNAVAILABLE',
      'The letter could not be sent, try again in a minute',
      undefined,
      RETRY_AFTER_SECONDS,
    );

  return {
    async send(letter): Promise<void> {
      const body = {
        sender: deps.from,
        to: [{ email: letter.to }],
        subject: letter.subject,
        // One body type per request (Brevo guide): our letters are plain text.
        textContent: letter.text,
        ...(deps.replyTo === undefined ? {} : { replyTo: { email: deps.replyTo } }),
      };
      let res: Response;
      try {
        res = await doFetch(BREVO_SEND_URL, {
          method: 'POST',
          headers: {
            'api-key': deps.apiKey,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        // Network error or timeout: Brevo may still deliver; the buyer asks for a new code anyway.
        logger.error({ err: String(err) }, 'mail send failed: no answer from Brevo');
        throw unavailable();
      }
      const answer: unknown = await res.json().catch(() => null);
      if (res.status !== 201) {
        const { code, message } = brevoError(answer);
        logger.error(
          { status: res.status, brevoCode: code, brevoMessage: message },
          'mail rejected by Brevo',
        );
        throw unavailable();
      }
      const messageId =
        typeof answer === 'object' && answer !== null && 'messageId' in answer
          ? String(answer.messageId)
          : null;
      logger.info({ messageId }, 'mail accepted by Brevo');
    },
  };
}

/** `{code, message}` of a Brevo error body; anything else → nulls. */
function brevoError(answer: unknown): { code: string | null; message: string | null } {
  if (typeof answer !== 'object' || answer === null) return { code: null, message: null };
  const a = answer as Record<string, unknown>;
  return {
    code: typeof a['code'] === 'string' ? a['code'] : null,
    message: typeof a['message'] === 'string' ? a['message'] : null,
  };
}
