import { afterEach, describe, expect, it, vi } from 'vitest';
import { signInLetter } from '../../../src/modules/auth/auth.mailer.js';
import { loadConfig } from '../../../src/shared/config.js';
import { AppError } from '../../../src/shared/errors.js';
import { BREVO_SEND_URL, createBrevoTransport } from '../../../src/shared/mail.js';
import { createTestApp } from '../../support/app.js';

type Sent = { url: string; init: RequestInit };

/** A fetch that records what was sent and answers with the given status and body. */
function fakeBrevo(
  status = 201,
  body: unknown = { messageId: '<1@relay>' },
): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { fetch: f, sent };
}

const payload = (s: Sent | undefined): Record<string, unknown> =>
  JSON.parse(String(s?.init.body)) as Record<string, unknown>;

const LETTER = { to: 'buyer@test.local', subject: 'Hi', text: 'Body' };
const FROM = { email: 'no-reply@neuzeta.com', name: 'neuzeta' };

describe('Brevo transport', () => {
  it('POSTs a plain-text letter with the api-key header', async () => {
    const brevo = fakeBrevo();
    await createBrevoTransport({ apiKey: 'xkeysib-1', from: FROM, fetch: brevo.fetch }).send(
      LETTER,
    );

    expect(brevo.sent).toHaveLength(1);
    const [call] = brevo.sent;
    expect(call?.url).toBe(BREVO_SEND_URL);
    expect(call?.init.method).toBe('POST');
    expect(call?.init.headers).toMatchObject({
      'api-key': 'xkeysib-1',
      'content-type': 'application/json',
    });
    expect(payload(call)).toEqual({
      sender: FROM,
      to: [{ email: 'buyer@test.local' }],
      subject: 'Hi',
      textContent: 'Body',
    });
  });

  it('adds replyTo only when configured', async () => {
    const brevo = fakeBrevo();
    const transport = createBrevoTransport({
      apiKey: 'k',
      from: FROM,
      replyTo: 'support@neuzeta.com',
      fetch: brevo.fetch,
    });
    await transport.send(LETTER);
    expect(payload(brevo.sent[0])['replyTo']).toEqual({ email: 'support@neuzeta.com' });
  });

  it.each([
    [
      'a rejected request (400 with a Brevo error body)',
      fakeBrevo(400, { code: 'unauthorized', message: 'Key not found' }).fetch,
    ],
    ['an unexpected 2xx (202 scheduled)', fakeBrevo(202, {}).fetch],
    [
      'a body that is not JSON',
      (async () => new Response('<html>', { status: 502 })) as typeof fetch,
    ],
    [
      'no answer (network error / timeout)',
      (async () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }) as typeof fetch,
    ],
  ])('%s → 503 MAIL_UNAVAILABLE with Retry-After 60', async (_case, f) => {
    const err = await createBrevoTransport({ apiKey: 'k', from: FROM, fetch: f })
      .send(LETTER)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ code: 'MAIL_UNAVAILABLE', statusCode: 503, retryAfterSeconds: 60 });
  });

  it('gives up after the timeout instead of hanging', async () => {
    const hanging = ((_: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as typeof fetch;
    const err = await createBrevoTransport({
      apiKey: 'k',
      from: FROM,
      fetch: hanging,
      timeoutMs: 20,
    })
      .send(LETTER)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'MAIL_UNAVAILABLE' });
  });
});

describe('sign-in letter', () => {
  it('has the code (spaced), the link and the lifetime in both languages', () => {
    const now = Date.parse('2026-12-08T10:00:00Z');
    const letter = signInLetter(
      'https://neuzeta.com',
      {
        email: 'a@test.local',
        code: '123456',
        linkToken: 'tok/en',
        expiresAt: new Date(now + 10 * 60_000),
      },
      now,
    );
    expect(letter.to).toBe('a@test.local');
    expect(letter.subject).toMatch(/^123456 /);
    expect(letter.text).toContain('Your sign-in code: 123 456');
    expect(letter.text).toContain('Ваш код для входу: 123 456');
    expect(letter.text).toContain('https://neuzeta.com/login/verify#token=tok%2Fen');
    expect(letter.text).toContain('work for 10 minutes');
    expect(letter.text).toContain('діють 10 хв');
  });
});

describe('config: MAILER=brevo', () => {
  const base = {
    DATA_SOURCE: 'memory',
    WEBHOOK_SECRET: 'x'.repeat(16),
    ADMIN_EMAIL: 'admin@test.local',
    MAILER: 'brevo',
  };
  const full = {
    ...base,
    BREVO_API_KEY: 'xkeysib-1',
    MAIL_FROM: 'no-reply@neuzeta.com',
    APP_BASE_URL: 'https://neuzeta.com',
  };

  it('needs the API key, the sender and the public site address', () => {
    for (const missing of ['BREVO_API_KEY', 'MAIL_FROM', 'APP_BASE_URL'] as const) {
      const env: Record<string, string> = { ...full };
      delete env[missing];
      expect(() => loadConfig(env)).toThrow(/MAILER=brevo needs/);
    }
  });

  it('builds the sender with the default name; replyTo is optional', () => {
    expect(loadConfig(full).brevo).toEqual({
      apiKey: 'xkeysib-1',
      from: { email: 'no-reply@neuzeta.com', name: 'neuzeta' },
    });
    expect(loadConfig({ ...full, MAIL_REPLY_TO: 'support@neuzeta.com' }).brevo?.replyTo).toBe(
      'support@neuzeta.com',
    );
  });

  it('other mailers carry no Brevo settings', () => {
    expect(loadConfig({ ...base, MAILER: 'console' }).brevo).toBeNull();
  });
});

/** Through the whole app: MAILER=brevo routes POST /auth/code to Brevo and maps its failure. */
describe('sign-in over HTTP with MAILER=brevo', () => {
  const env = {
    MAILER: 'brevo',
    BREVO_API_KEY: 'xkeysib-1',
    MAIL_FROM: 'no-reply@neuzeta.com',
    APP_BASE_URL: 'https://neuzeta.com',
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  type Answer = { statusCode: number; headers: Record<string, unknown>; json: () => unknown };

  const requestCode = async (
    status: number,
    body: unknown,
  ): Promise<{ res: Answer; sent: Sent[] }> => {
    const brevo = fakeBrevo(status, body);
    vi.stubGlobal('fetch', brevo.fetch);
    const t = await createTestApp(env);
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/code',
      payload: { email: 'buyer@test.local' },
    });
    await t.close();
    return { res, sent: brevo.sent };
  };

  it('sends the code letter through Brevo', async () => {
    const { res, sent } = await requestCode(201, { messageId: '<1@relay>' });
    expect(res.statusCode).toBeLessThan(300);
    expect(sent).toHaveLength(1);
    const body = payload(sent[0]);
    expect(body['to']).toEqual([{ email: 'buyer@test.local' }]);
    expect(String(body['textContent'])).toContain('https://neuzeta.com/login/verify#token=');
  });

  it('Brevo refuses → 503 MAIL_UNAVAILABLE with Retry-After, not 500', async () => {
    const { res } = await requestCode(400, { code: 'unauthorized', message: 'Key not found' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: { code: 'MAIL_UNAVAILABLE' } });
    expect(res.headers['retry-after']).toBe('60');
  });
});
