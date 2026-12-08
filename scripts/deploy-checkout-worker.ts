/**
 * `npm run deploy:checkout` — publishes deploy/cloudflare/checkout-worker.js as the Cloudflare
 * Worker "nzeta-checkout" on pay.neuzeta.com (docs/product/payments.md).
 *
 * Reads from .env: CLOUDFLARE_API_TOKEN (Workers Scripts Edit on the account, Workers Routes Edit
 * on the zone) and PAYGATE_API_DOMAIN, which becomes the Worker secret PAYGATE_ENDPOINT: it is
 * never written to the repository or printed. Safe to run again: every step is a PUT.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

const ROOT = process.cwd();
const ZONE = 'neuzeta.com';
const HOST = 'pay.neuzeta.com';
const SCRIPT = 'nzeta-checkout';
const MODULE = 'checkout-worker.js';
const API = 'https://api.cloudflare.com/client/v4';

interface CfAnswer<T> {
  success: boolean;
  result: T;
  errors: { code: number; message: string }[];
}

const env = parseEnv(readFileSync(join(ROOT, '.env'), 'utf8'));
const token = env['CLOUDFLARE_API_TOKEN'];
const endpoint = env['PAYGATE_API_DOMAIN'];
if (!token || !endpoint) {
  console.error('.env needs CLOUDFLARE_API_TOKEN and PAYGATE_API_DOMAIN');
  process.exit(1);
}

async function cf<T>(method: string, path: string, body?: FormData | object): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token ?? ''}`,
      ...(body === undefined || isForm ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: isForm ? body : JSON.stringify(body) }),
  });
  const answer = (await res.json()) as CfAnswer<T>;
  if (!answer.success) {
    const why = answer.errors.map((e) => `${e.code} ${e.message}`).join('; ');
    throw new Error(`${method} ${path}: ${why}`);
  }
  return answer.result;
}

async function main(): Promise<void> {
  const [zone] = await cf<{ id: string; account: { id: string } }[]>('GET', `/zones?name=${ZONE}`);
  if (!zone) throw new Error(`zone ${ZONE} not visible to the token`);
  const account = zone.account.id;

  const form = new FormData();
  form.append(
    'metadata',
    JSON.stringify({
      main_module: MODULE,
      compatibility_date: '2026-11-01',
      bindings: [{ type: 'secret_text', name: 'PAYGATE_ENDPOINT', text: endpoint }],
    }),
  );
  const code = readFileSync(join(ROOT, 'deploy/cloudflare', MODULE), 'utf8');
  form.append(MODULE, new Blob([code], { type: 'application/javascript+module' }), MODULE);
  await cf('PUT', `/accounts/${account}/workers/scripts/${SCRIPT}`, form);
  console.log(`worker ${SCRIPT} uploaded`);

  // Only our domain serves it: no second public address on workers.dev.
  await cf('POST', `/accounts/${account}/workers/scripts/${SCRIPT}/subdomain`, { enabled: false });
  console.log('workers.dev address off');

  await cf('PUT', `/accounts/${account}/workers/domains`, {
    hostname: HOST,
    service: SCRIPT,
    zone_id: zone.id,
    environment: 'production',
  });
  console.log(`https://${HOST}${'/process-payment.php'} → ${SCRIPT}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
