/**
 * `npm run dev:pay-crypto -- <invoiceId> <method> <amount>` — local stand-in for the crypto
 * provider's callback (PAYMENTS_PROVIDER=fake): the transaction "arrives" at the fake deposit
 * address of the invoice. Run it twice with smaller amounts to see a partial payment add up.
 * Uses WEBHOOK_SECRET from .env, which signs fake callbacks.
 */
import { createHmac, randomUUID } from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

async function main(): Promise<void> {
  const [invoiceId, method, amount] = process.argv.slice(2);
  const secret = process.env['WEBHOOK_SECRET'];
  if (!invoiceId || !method || !amount) {
    throw new Error('usage: npm run dev:pay-crypto -- <invoiceId> <method> <amount>');
  }
  if (!secret) throw new Error('WEBHOOK_SECRET is not set (see .env.example)');
  const query = new URLSearchParams({
    invoice: invoiceId,
    coin: method,
    txid_in: `dev_${randomUUID()}`,
    address_in: `FAKE-${invoiceId}`,
    value_coin: amount,
  }).toString();
  const signature = createHmac('sha256', secret).update(query).digest('hex');
  const port = process.env['PORT'] ?? '3000';
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/payments/crypto/callback?${query}`, {
    headers: { 'x-paygate-signature': signature },
  });
  process.stdout.write(`${res.status} ${await res.text()}\n`);
  if (!res.ok) process.exit(1);
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
