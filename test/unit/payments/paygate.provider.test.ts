import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  callbackToken,
  createPayGateProvider,
  PAYGATE_CALLBACK_KEY_V1,
  type PayGateDeps,
} from '../../../src/modules/licenses/licenses.payments.paygate.js';
import { AppError } from '../../../src/shared/errors.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const CALLBACK = 'https://shop.test/api/v1/payments/crypto/callback';
const SECRET = 'x'.repeat(64);
const TRON = 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL';
const EVM = '0x0425aFd1b0bE5c4b0b2C2f4E1D1C9A4b2e8F3a11';
const INVOICE = '7d0f9a52-6c1e-4f4e-9d2a-0c8e5b1a2f33';

type FetchCall = { url: string };
type Signed = { rawQuery: string; signature: string; keyId: string };

function provider(
  overrides: Partial<PayGateDeps> = {},
  responses: Record<string, unknown> = {},
  calls: FetchCall[] = [],
): ReturnType<typeof createPayGateProvider> {
  const fakeFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push({ url });
    const path = new URL(url).pathname;
    const body = responses[path];
    if (body === undefined) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return createPayGateProvider({
    apiDomain: 'api-shop-0123.paygate.to',
    callbackUrl: CALLBACK,
    callbackSecret: SECRET,
    wallets: { tron: TRON, evm: EVM },
    publicKeys: { v1: PEM },
    fetch: fakeFetch,
    ...overrides,
  });
}

/** A callback as PayGate sends it: our params first, its own after, RSA over "{url}?{query}". */
function signedCallback(
  params: Record<string, string>,
  keyId = 'v1',
): {
  rawQuery: string;
  signature: string;
  keyId: string;
} {
  const rawQuery = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  const signature = sign('sha256', Buffer.from(`${CALLBACK}?${rawQuery}`), privateKey).toString(
    'base64',
  );
  return { rawQuery, signature, keyId };
}

const paid = (overrides: Record<string, string> = {}): Record<string, string> => ({
  invoice: INVOICE,
  token: callbackToken(SECRET, INVOICE),
  value_coin: '11.13',
  coin: 'trc20_usdt',
  txid_in: 'abc123',
  txid_out: 'def456',
  address_in: 'TDepositAddr',
  value_forwarded_coin: '10.9',
  address_out: JSON.stringify({ [TRON]: 1 }),
  ...overrides,
});

describe('PayGate provider', () => {
  it('ships the published v1 key as a valid PEM', () => {
    expect(() =>
      createPayGateProvider({
        apiDomain: 'a',
        callbackUrl: CALLBACK,
        callbackSecret: SECRET,
        wallets: {},
      }),
    ).not.toThrow();
    expect(PAYGATE_CALLBACK_KEY_V1).toContain('BEGIN PUBLIC KEY');
  });

  it('offers only networks with a payout wallet: EVM covers BEP20 and Polygon', () => {
    expect(provider().cryptoMethods()).toEqual(['trc20_usdt', 'bep20_usdt', 'polygon_usdt']);
    expect(provider({ wallets: { ton: 'UQ'.padEnd(48, 'A') } }).cryptoMethods()).toEqual([
      'ton_usdt',
    ]);
  });

  it('createDeposit: our wallet and a callback carrying invoice + token; fee rounded up to a cent', async () => {
    const calls: FetchCall[] = [];
    const p = provider(
      {},
      {
        '/crypto/trc20/usdt/wallet.php': {
          address_in: 'TDepositAddr',
          ipn_token: 'ipn-1',
          callback_url: 'x',
        },
        '/crypto/trc20/usdt/fees.php': {
          status: 'success',
          estimated_cost: '2.1',
          estimated_cost_currency: { USD: '0.4012' },
        },
      },
      calls,
    );
    expect(await p.createDeposit(INVOICE, 'trc20_usdt')).toEqual({
      addressIn: 'TDepositAddr',
      ipnToken: 'ipn-1',
      networkFeeCents: 41,
    });
    const wallet = new URL(calls[0]?.url ?? '');
    expect(wallet.host).toBe('api-shop-0123.paygate.to');
    expect(wallet.searchParams.get('address')).toBe(TRON);
    expect(wallet.searchParams.get('callback')).toBe(
      `${CALLBACK}?invoice=${INVOICE}&token=${callbackToken(SECRET, INVOICE)}`,
    );
  });

  it('networkFeeCents (renewal): only the fee estimate is asked, no new address', async () => {
    const calls: FetchCall[] = [];
    const p = provider(
      {},
      { '/crypto/ton/usdt/fees.php': { estimated_cost_currency: { USD: '0.05' } } },
      calls,
    );
    expect(await p.networkFeeCents('ton_usdt')).toBe(5);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/crypto/ton/usdt/fees.php']);
    await expect(provider({}, {}).networkFeeCents('ton_usdt')).rejects.toMatchObject({
      code: 'PAYMENTS_UNAVAILABLE',
    });
  });

  it('createDeposit: an error answer or no address → PAYMENTS_UNAVAILABLE', async () => {
    const down = provider({}, {});
    await expect(down.createDeposit(INVOICE, 'trc20_usdt')).rejects.toMatchObject({
      code: 'PAYMENTS_UNAVAILABLE',
    });
    const noAddress = provider(
      {},
      { '/crypto/trc20/usdt/wallet.php': { status: 'error', message: 'bad wallet' } },
    );
    await expect(noAddress.createDeposit(INVOICE, 'trc20_usdt')).rejects.toBeInstanceOf(AppError);
  });

  it('verifyCallback: a correctly signed payment to our wallet is CONFIRMED', async () => {
    expect(await provider().verifyCallback(signedCallback(paid()))).toEqual({
      kind: 'CONFIRMED',
      invoiceId: INVOICE,
      txid: 'abc123',
      coin: 'trc20_usdt',
      addressIn: 'TDepositAddr',
      valueCoin: '11.13',
    });
  });

  it.each([
    ['no signature', (c: Signed): Signed => ({ ...c, signature: '' }), 'signature_absent'],
    ['unknown key id', (c: Signed): Signed => ({ ...c, keyId: 'v9' }), 'unknown_key_id'],
    [
      'one byte changed',
      (c: Signed): Signed => ({
        ...c,
        rawQuery: c.rawQuery.replace('11.13', '91.13'),
      }),
      'signature_mismatch',
    ],
  ])('verifyCallback rejects: %s', async (_name, tamper, reason) => {
    expect(await provider().verifyCallback(tamper(signedCallback(paid())))).toEqual({
      kind: 'REJECTED',
      reason,
    });
  });

  it('verifyCallback rejects a genuine PayGate callback for a URL we did not issue (token)', async () => {
    const forged = signedCallback(paid({ token: callbackToken('y'.repeat(64), INVOICE) }));
    expect(await provider().verifyCallback(forged)).toEqual({
      kind: 'REJECTED',
      reason: 'order_token_mismatch',
    });
  });

  it("verifyCallback rejects money that went to somebody else's wallet", async () => {
    const elsewhere = signedCallback(paid({ address_out: JSON.stringify({ TOtherWallet: 1 }) }));
    expect(await provider().verifyCallback(elsewhere)).toMatchObject({
      reason: 'payout_not_to_our_wallet',
    });
    const split = signedCallback(
      paid({ address_out: JSON.stringify({ [TRON]: 0.5, TOther: 0.49 }) }),
    );
    expect(await provider().verifyCallback(split)).toMatchObject({
      reason: 'payout_not_to_our_wallet',
    });
  });

  it('verifyCallback: pending=1 is PENDING; a coin we do not accept is rejected', async () => {
    expect(await provider().verifyCallback(signedCallback(paid({ pending: '1' })))).toEqual({
      kind: 'PENDING',
    });
    expect(await provider().verifyCallback(signedCallback(paid({ coin: 'btc' })))).toMatchObject({
      reason: 'unexpected_coin',
    });
  });

  it("a parameter planted twice: the provider's (last) value wins, as the SDK reads it", async () => {
    const params = paid();
    const rawQuery = `value_coin=999&${Object.entries(params)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&')}`;
    const signature = sign('sha256', Buffer.from(`${CALLBACK}?${rawQuery}`), privateKey).toString(
      'base64',
    );
    expect(await provider().verifyCallback({ rawQuery, signature, keyId: 'v1' })).toMatchObject({
      valueCoin: '11.13',
    });
  });
});
