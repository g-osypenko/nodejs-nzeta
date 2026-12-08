/**
 * Cloudflare Worker on pay.neuzeta.com: the hosted card checkout of PayGate on our own domain
 * (docs/product/payments.md, "Сторінка оплати карткою"). Deployed by `npm run deploy:checkout`.
 *
 * Narrower than PayGate's template (github.com/paygate-to/white-label-api, worker.js), which
 * proxies every path: only GET/HEAD /process-payment.php passes, so our domain is not an open door
 * to the whole endpoint API. The dedicated endpoint (env.PAYGATE_ENDPOINT, a Worker secret) never
 * reaches the buyer: redirects and HTML that name it are rewritten to this host, and an error page
 * of the endpoint is replaced by our own.
 */

const PATH = '/process-payment.php';

export default {
  /**
   * @param {Request} request
   * @param {{ PAYGATE_ENDPOINT: string }} env
   * @returns {Promise<Response>}
   */
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== PATH || (request.method !== 'GET' && request.method !== 'HEAD')) {
      return page(404, 'Not found');
    }
    const ownHost = url.host;
    const upstream = new URL(url.pathname + url.search, `https://${env.PAYGATE_ENDPOINT}`);

    const headers = new Headers(request.headers);
    headers.delete('cookie');
    headers.delete('host');
    // PayGate's template sends the buyer's country: services are offered by region.
    headers.set('PGTO-IPCountry', request.cf?.country ?? 'XX');

    const response = await fetch(upstream, { method: request.method, headers, redirect: 'manual' });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      const out = new Response(null, { status: response.status, headers: response.headers });
      if (location !== null) {
        out.headers.set(
          'location',
          hideEndpoint(new URL(location, upstream).toString(), env, ownHost),
        );
      }
      return out;
    }
    if (response.status >= 400) {
      // The endpoint's own error page may name it: the buyer gets ours instead.
      return page(
        502,
        'The payment page is unavailable right now. Go back to the order and try again, or ask for help on Discord.',
      );
    }
    const type = response.headers.get('content-type') ?? '';
    if (!type.includes('text/html')) return response;
    const html = hideEndpoint(await response.text(), env, ownHost);
    const out = new Response(html, { status: response.status, headers: response.headers });
    out.headers.delete('content-length');
    return out;
  },
};

/** Every mention of the endpoint host becomes our host. */
function hideEndpoint(text, env, ownHost) {
  return text.split(env.PAYGATE_ENDPOINT).join(ownHost);
}

function page(status, message) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>nzeta</title><p style="font-family:sans-serif">${message}</p>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}
