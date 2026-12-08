import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../../../deploy/cloudflare/checkout-worker.js';

const ENDPOINT = 'api-shop-0123456789abcdef01234567.paygate.to';
const env = { PAYGATE_ENDPOINT: ENDPOINT };
const PAY = 'https://pay.neuzeta.com/process-payment.php?address=abc&amount=17.59&provider=stix';

type Seen = { url: string; headers: Headers; method: string };

/** Upstream stand-in: records the request and answers with the given response. */
function upstream(answer: () => Response): Seen[] {
  const seen: Seen[] = [];
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    seen.push({
      url: String(input),
      headers: new Headers(init?.headers),
      method: init?.method ?? 'GET',
    });
    return answer();
  });
  return seen;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('checkout worker (pay.neuzeta.com → PayGate endpoint)', () => {
  it('forwards GET /process-payment.php with its query to the endpoint', async () => {
    const seen = upstream(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://stixramp.com/buy.php?x=1' },
        }),
    );
    const req = new Request(PAY, {
      headers: { cookie: 'lch_session=secret', 'accept-language': 'uk' },
    });
    const res = await worker.fetch(req, env);

    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(
      `https://${ENDPOINT}/process-payment.php?address=abc&amount=17.59&provider=stix`,
    );
    expect(seen[0]?.headers.get('cookie')).toBeNull();
    expect(seen[0]?.headers.get('accept-language')).toBe('uk');
    expect(seen[0]?.headers.get('PGTO-IPCountry')).toBe('XX');
    // A redirect to the card service passes untouched.
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://stixramp.com/buy.php?x=1');
  });

  it.each([
    [
      'another path of the endpoint API',
      'https://pay.neuzeta.com/control/wallet.php?address=x',
      'GET',
    ],
    ['the root', 'https://pay.neuzeta.com/', 'GET'],
    ['a POST to the checkout', PAY, 'POST'],
  ])('refuses %s with 404 and never calls the endpoint', async (_case, url, method) => {
    const seen = upstream(() => new Response('should not be called'));
    const res = await worker.fetch(new Request(url, { method }), env);
    expect(res.status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it('a redirect back to the endpoint is rewritten to our host', async () => {
    upstream(
      () =>
        new Response(null, { status: 302, headers: { location: '/process-payment.php?step=2' } }),
    );
    const res = await worker.fetch(new Request(PAY), env);
    expect(res.headers.get('location')).toBe('https://pay.neuzeta.com/process-payment.php?step=2');
  });

  it('HTML naming the endpoint is rewritten; other bodies pass as they are', async () => {
    upstream(
      () =>
        new Response(`<a href="https://${ENDPOINT}/process-payment.php?p=1">pay</a>`, {
          headers: { 'content-type': 'text/html; charset=UTF-8' },
        }),
    );
    const html = await (await worker.fetch(new Request(PAY), env)).text();
    expect(html).toBe('<a href="https://pay.neuzeta.com/process-payment.php?p=1">pay</a>');
    expect(html).not.toContain(ENDPOINT);

    upstream(
      () =>
        new Response(`{"host":"${ENDPOINT}"}`, { headers: { 'content-type': 'application/json' } }),
    );
    expect(await (await worker.fetch(new Request(PAY), env)).text()).toContain(ENDPOINT);
  });

  it('an error of the endpoint becomes our own page that does not name it', async () => {
    upstream(() => new Response(`Error at ${ENDPOINT}: provider down`, { status: 400 }));
    const res = await worker.fetch(new Request(PAY), env);
    expect(res.status).toBe(502);
    const body = await res.text();
    expect(body).not.toContain(ENDPOINT);
    expect(body).toContain('Discord');
  });
});
