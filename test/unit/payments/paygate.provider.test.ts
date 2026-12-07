import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  callbackToken,
  createPayGateProvider,
  PAYGATE_CALLBACK_KEY_V1,
  parseCardProviders,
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

  it('offers only networks with a payout wallet: EVM covers BEP20 and Polygon, USDT and USDC', () => {
    expect(provider().cryptoMethods()).toEqual([
      'trc20_usdt',
      'bep20_usdt',
      'bep20_usdc',
      'polygon_usdt',
      'polygon_usdc',
    ]);
    expect(
      provider({
        wallets: { sol: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' },
      }).cryptoMethods(),
    ).toEqual(['sol_usdt', 'sol_usdc']);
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

  describe('card (provider-status → control/wallet.php → process-payment.php, USDC on Polygon)', () => {
    const CHECKOUT = 'pay.shop.test';
    // PayGate returns the link address already percent-encoded (SDK: address_in, keepEncoded).
    const ENCODED = 'abc%2Bdef%3D%3D';

    it('available only with a checkout domain and an EVM wallet', () => {
      expect(provider().cardAvailable()).toBe(false);
      expect(provider({ checkoutDomain: CHECKOUT }).cardAvailable()).toBe(true);
      expect(provider({ checkoutDomain: CHECKOUT, wallets: { tron: TRON } }).cardAvailable()).toBe(
        false,
      );
    });

    // Trimmed live answer of control/provider-status (December 2026) plus entries that must be skipped.
    const STATUS = {
      providers: [
        {
          id: 'stripe',
          provider_name: 'Stripe (US/EU)',
          status: 'active',
          fees: '2% + Provider',
          minimum_currency: 'USD',
          minimum_amount: 2,
        },
        {
          id: 'moonpay',
          provider_name: 'Stix (MoonPay)',
          status: 'active',
          fees: '5% + Provider',
          minimum_currency: 'USD',
          minimum_amount: 15,
        },
        {
          id: 'revolut',
          provider_name: 'Revolut (EU/EEA)',
          status: 'active',
          fees: '2% + Provider',
          minimum_currency: 'EUR',
          minimum_amount: 6,
        },
        {
          id: 'rampnetwork',
          provider_name: 'ramp.network',
          status: 'unstable',
          fees: '3% + Provider',
          minimum_currency: 'USD',
          minimum_amount: 8,
        },
        {
          id: 'oddcoin',
          provider_name: 'Odd',
          status: 'active',
          fees: '2% + Provider',
          minimum_currency: 'XYZ',
          minimum_amount: 1,
        },
        {
          id: 'nofee',
          provider_name: 'No fee',
          status: 'active',
          fees: 'Provider',
          minimum_currency: 'USD',
          minimum_amount: 1,
        },
        {
          id: 'bad id&x=1',
          provider_name: 'Bad',
          status: 'active',
          fees: '2%',
          minimum_currency: 'USD',
          minimum_amount: 1,
        },
        'junk',
      ],
    };

    it('cardProviders: active services with the gateway share and the minimum in USD; odd entries skipped', async () => {
      expect(parseCardProviders(STATUS)).toEqual([
        { id: 'stripe', name: 'Stripe (US/EU)', feeRate: 0.02, minimumUsd: 2 },
        { id: 'moonpay', name: 'Stix (MoonPay)', feeRate: 0.05, minimumUsd: 15 },
        { id: 'revolut', name: 'Revolut (EU/EEA)', feeRate: 0.02, minimumUsd: 7.2 }, // EUR × 1.2
      ]);
      expect(parseCardProviders({})).toEqual([]);
    });

    it('cardProviders: asked once per 10 minutes; PayGate down → the last list, none yet → PAYMENTS_UNAVAILABLE', async () => {
      let clock = 0;
      const calls: FetchCall[] = [];
      const responses: Record<string, unknown> = { '/control/provider-status': STATUS };
      const p = provider({ checkoutDomain: CHECKOUT, now: () => clock }, responses, calls);
      expect(await p.cardProviders()).toHaveLength(3);
      clock = 9 * 60_000;
      await p.cardProviders();
      expect(calls).toHaveLength(1);
      clock = 11 * 60_000;
      delete responses['/control/provider-status'];
      expect(await p.cardProviders()).toHaveLength(3); // stale, from the cache
      expect(calls).toHaveLength(2);

      const fresh = provider({ checkoutDomain: CHECKOUT }, {});
      await expect(fresh.cardProviders()).rejects.toMatchObject({ code: 'PAYMENTS_UNAVAILABLE' });
      const off = provider({}, responses, calls);
      expect(await off.cardProviders()).toEqual([]); // card is off: PayGate is not asked
      expect(calls).toHaveLength(2);
    });

    it('createCardCheckout: our EVM wallet + callback; straight to the chosen service on our domain, address passed as encoded', async () => {
      const calls: FetchCall[] = [];
      const p = provider(
        { checkoutDomain: CHECKOUT },
        {
          '/control/wallet.php': {
            address_in: ENCODED,
            polygon_address_in: '0xPolygonDeposit',
            callback_url: 'x',
            ipn_token: 'ipn-card',
          },
        },
        calls,
      );
      const checkout = await p.createCardCheckout({
        invoiceId: INVOICE,
        amountUsd: '12.23',
        email: 'buyer+1@example.com',
        provider: 'stripe',
      });
      expect(checkout.addressIn).toBe('0xPolygonDeposit');
      expect(checkout.ipnToken).toBe('ipn-card');
      expect(checkout.url).toBe(
        `https://${CHECKOUT}/process-payment.php?address=${ENCODED}&amount=12.23&provider=stripe&email=buyer%2B1%40example.com&currency=USD`,
      );
      const wallet = new URL(calls[0]?.url ?? '');
      expect(wallet.pathname).toBe('/control/wallet.php');
      expect(wallet.searchParams.get('address')).toBe(EVM);
      expect(wallet.searchParams.get('callback')).toBe(
        `${CALLBACK}?invoice=${INVOICE}&token=${callbackToken(SECRET, INVOICE)}`,
      );
    });

    it('createCardCheckout: an address that could add a parameter is encoded; no wallet → PAYMENTS_UNAVAILABLE', async () => {
      const odd = provider(
        { checkoutDomain: CHECKOUT },
        { '/control/wallet.php': { address_in: 'a&amount=0.01', polygon_address_in: '0xP' } },
      );
      const { url } = await odd.createCardCheckout({
        invoiceId: INVOICE,
        amountUsd: '12.23',
        email: 'b@example.com',
        provider: 'stripe',
      });
      expect(new URL(url).searchParams.get('amount')).toBe('12.23');
      expect(new URL(url).searchParams.get('address')).toBe('a&amount=0.01');
      const empty = provider({ checkoutDomain: CHECKOUT }, { '/control/wallet.php': {} });
      await expect(
        empty.createCardCheckout({
          invoiceId: INVOICE,
          amountUsd: '1',
          email: 'b@example.com',
          provider: 'stripe',
        }),
      ).rejects.toMatchObject({ code: 'PAYMENTS_UNAVAILABLE' });
    });

    it('verifyCallback: USDC on Polygon to our EVM wallet is CONFIRMED (card or crypto); no EVM wallet → rejected', async () => {
      const usdc = paid({
        coin: 'polygon_usdc',
        address_in: '0xPolygonDeposit',
        value_coin: '11.02',
        address_out: JSON.stringify({ [EVM.toLowerCase()]: 1 }),
      });
      expect(
        await provider({ checkoutDomain: CHECKOUT }).verifyCallback(signedCallback(usdc)),
      ).toMatchObject({ kind: 'CONFIRMED', coin: 'polygon_usdc', valueCoin: '11.02' });
      // polygon_usdc is a crypto method too: the EVM wallet alone is enough.
      expect(await provider().verifyCallback(signedCallback(usdc))).toMatchObject({
        kind: 'CONFIRMED',
      });
      expect(
        await provider({ wallets: { tron: TRON } }).verifyCallback(signedCallback(usdc)),
      ).toMatchObject({ reason: 'unexpected_coin' });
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
