import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Link, useParams } from 'react-router';
import {
  api,
  describeError,
  type CardOption,
  type CryptoInvoice,
  type PaymentMethods,
} from '../api';
import { useI18n } from '../i18n';
import { DISCORD_INVITE } from '../links';
import { useAuthed } from './useAuthed';

const POLL_MS = 10_000;

function CopyButton({ text }: { text: string }): ReactElement {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="button secondary small"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => setDone(true));
      }}
    >
      {done ? t.order.copied : t.order.copy}
    </button>
  );
}

/**
 * Seconds left, ticking locally between polls. The server's `secondsLeft` resets it on every poll,
 * so a wrong clock on the buyer's device does not matter.
 */
function useCountdown(secondsLeft: number | null): number | null {
  const [left, setLeft] = useState(secondsLeft);
  useEffect(() => {
    setLeft(secondsLeft);
    if (secondsLeft === null || secondsLeft <= 0) return undefined;
    const deadline = Date.now() + secondsLeft * 1000;
    const timer = setInterval(() => {
      setLeft(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    }, 1000);
    return (): void => clearInterval(timer);
  }, [secondsLeft]);
  return left;
}

const mmss = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** Method id of a card invoice (the server's CARD_METHOD). */
const CARD = 'card';

function DevPay({
  invoice,
  amount,
}: {
  invoice: CryptoInvoice;
  amount: string;
}): ReactElement | null {
  const { t } = useI18n();
  if (!invoice.address.startsWith('FAKE-')) return null;
  // A card payment arrives as USDC on Polygon.
  const coin = invoice.method === CARD ? 'polygon_usdc' : invoice.method;
  return (
    <p className="muted">
      {t.order.devPay}{' '}
      <code>
        npm run dev:pay-crypto -- {invoice.id} {coin} {amount}
      </code>
    </p>
  );
}

/**
 * Card first: a button per payment service, each at its own price (the gateway's fee differs by
 * service); the button opens that service's page. Once started, the order shows the card invoice
 * and the buyer can choose again.
 */
function CardPayment({
  orderId,
  current,
  onChanged,
}: {
  orderId: string;
  current: CryptoInvoice | null;
  onChanged: () => void;
}): ReactElement {
  const { t } = useI18n();
  const [options, setOptions] = useState<CardOption[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  // Fake provider: no page to open, the dev command is shown instead.
  const [fake, setFake] = useState<CryptoInvoice | null>(null);
  const partial = (fake ?? current)?.status === 'PARTIAL';

  useEffect(() => {
    if (partial) return;
    api.cardOptions(orderId).then(setOptions).catch(setFailure);
  }, [orderId, partial]);

  const start = async (provider: string): Promise<void> => {
    setBusy(provider);
    setFailure(null);
    try {
      const { url, invoice } = await api.cardPayment(orderId, provider);
      if (invoice.address.startsWith('FAKE-')) {
        setFake(invoice);
        onChanged();
        return;
      }
      window.location.assign(url);
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(null);
    }
  };

  const invoice = fake ?? current;
  if (invoice?.status === 'PARTIAL') {
    return (
      <div className="invoice">
        <p className="warning">{t.order.cardPartial(invoice.received, invoice.amount)}</p>
        <p className="muted">
          {t.order.supportBefore}{' '}
          <a href={DISCORD_INVITE} target="_blank" rel="noreferrer">
            {t.order.supportLink}
          </a>{' '}
          {t.order.supportAfter(orderId)}
        </p>
      </div>
    );
  }
  return (
    <div className="card-pay">
      <p>
        <strong>{t.order.payByCard}</strong>
      </p>
      {invoice && <p className="muted">{t.order.cardStarted(invoice.amount)}</p>}
      <p className="muted">{invoice ? t.order.cardAgain : t.order.cardNote}</p>
      {options === null && failure === null && <p className="muted">{t.loading}</p>}
      {options?.length === 0 && <p className="muted">{t.order.cardNone}</p>}
      {options && options.length > 0 && (
        <div className="card-services">
          {options.map((o) => (
            <button
              key={o.provider}
              type="button"
              className="button secondary card-service"
              disabled={busy !== null}
              onClick={() => void start(o.provider)}
            >
              <span>{o.name}</span>
              <span className="price">${o.amount}</span>
            </button>
          ))}
        </div>
      )}
      {failure !== null && <p className="error">{describeError(failure, t.errors)}</p>}
      {invoice && <DevPay invoice={invoice} amount={invoice.amount} />}
    </div>
  );
}

/**
 * Network choice → address and exact amount for 30 minutes; a short payment → the rest to the same
 * address. The state comes from the server (`current`, refreshed by polling the order).
 */
function CryptoPayment({
  orderId,
  methods,
  current,
  onChanged,
}: {
  orderId: string;
  methods: PaymentMethods['crypto'];
  current: CryptoInvoice | null;
  onChanged: () => void;
}): ReactElement {
  const { t } = useI18n();
  // The answer of POST until the next poll brings the same invoice from GET /orders/:id.
  const [chosen, setChosen] = useState<CryptoInvoice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  useEffect(() => setChosen(null), [current]);

  const invoice = chosen ?? current;
  const left = useCountdown(invoice?.status === 'AWAITING' ? invoice.secondsLeft : null);
  const expired = invoice?.status === 'EXPIRED' || (invoice?.status === 'AWAITING' && left === 0);

  const choose = async (method: string): Promise<void> => {
    setBusy(method);
    setFailure(null);
    try {
      setChosen(await api.cryptoInvoice(orderId, method));
      onChanged();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(null);
    }
  };

  const network = invoice ? (t.order.networkNames[invoice.method] ?? invoice.method) : '';

  if (invoice?.status === 'PARTIAL') {
    return (
      <div className="crypto-pay">
        <div className="invoice">
          <p>{t.order.partial(invoice.received, invoice.amount)}</p>
          <p>
            {t.order.sendRest} <strong className="amount">{invoice.remaining} USDT</strong>{' '}
            <CopyButton text={invoice.remaining} /> {t.order.sameAddress}
          </p>
          <p>
            <code className="key">{invoice.address}</code> <CopyButton text={invoice.address} />
          </p>
          <p className="warning">{t.order.onlyNetwork(network)}</p>
          <p className="muted">
            {t.order.supportBefore}{' '}
            <a href={DISCORD_INVITE} target="_blank" rel="noreferrer">
              {t.order.supportLink}
            </a>{' '}
            {t.order.supportAfter(orderId)}
          </p>
          <DevPay invoice={invoice} amount={invoice.remaining} />
        </div>
      </div>
    );
  }

  return (
    <div className="crypto-pay">
      {expired ? (
        <p className="warning">{t.order.expired}</p>
      ) : (
        <p className="muted">{t.order.pendingNote}</p>
      )}
      <p>{t.order.payWith}</p>
      <div className="period-toggle" role="group" aria-label={t.order.payWith}>
        {methods.map((m) => (
          <button
            key={m.id}
            type="button"
            aria-pressed={!expired && invoice?.method === m.id}
            className={!expired && invoice?.method === m.id ? 'active' : ''}
            disabled={busy !== null}
            onClick={() => void choose(m.id)}
          >
            {t.order.networkNames[m.id] ?? m.network}
          </button>
        ))}
      </div>
      {failure !== null && <p className="error">{describeError(failure, t.errors)}</p>}
      {invoice && !expired && (
        <div className="invoice">
          <p>
            {t.order.send} <strong className="amount">{invoice.amount} USDT</strong>{' '}
            <CopyButton text={invoice.amount} />
          </p>
          <p>
            {t.order.to} <code className="key">{invoice.address}</code>{' '}
            <CopyButton text={invoice.address} />
          </p>
          <p className="warning">{t.order.onlyNetwork(network)}</p>
          {left !== null && <p>{t.order.validFor(mmss(left))}</p>}
          <p className="muted">{t.order.feesNote}</p>
          <p className="muted">{t.order.waiting}</p>
          <DevPay invoice={invoice} amount={invoice.amount} />
        </div>
      )}
    </div>
  );
}

/** Card first, crypto below it; the invoice in progress decides which part shows its state. */
function Payment({
  orderId,
  current,
  onChanged,
}: {
  orderId: string;
  current: CryptoInvoice | null;
  onChanged: () => void;
}): ReactElement {
  const { t } = useI18n();
  const [methods, setMethods] = useState<PaymentMethods | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  useEffect(() => {
    api.paymentMethods().then(setMethods).catch(setFailure);
  }, []);

  if (failure !== null) return <p className="error">{describeError(failure, t.errors)}</p>;
  if (!methods) return <p className="muted">{t.loading}</p>;
  const card = current?.method === CARD ? current : null;
  const crypto = current && current.method !== CARD ? current : null;
  // Money that arrived binds the order to its invoice: the other way is not offered.
  const funded = current?.status === 'PARTIAL';
  const showCard = (methods.card && !(funded && crypto)) || card !== null;
  const showCrypto = (methods.crypto.length > 0 && !(funded && card)) || crypto !== null;
  if (!showCard && !showCrypto) return <p className="muted">{t.order.paymentsOff}</p>;
  return (
    <>
      {showCard && <CardPayment orderId={orderId} current={card} onChanged={onChanged} />}
      {showCard && showCrypto && <p className="or">{t.order.orCrypto}</p>}
      {showCrypto && (
        <CryptoPayment
          orderId={orderId}
          methods={methods.crypto}
          current={crypto}
          onChanged={onChanged}
        />
      )}
    </>
  );
}

export function OrderPage(): ReactElement {
  const { id = '' } = useParams();
  const { t, formatDate, formatPrice } = useI18n();
  const { data: order, error, reload } = useAuthed(() => api.order(id), [id]);
  const pending = order?.status === 'PENDING';
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  // The provider confirms on its own schedule: poll while the order waits for the payment.
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setInterval(() => reloadRef.current(), POLL_MS);
    return (): void => clearInterval(timer);
  }, [pending]);

  return (
    <section className="narrow">
      <h1>{t.order.title}</h1>
      {error && <p className="error">{error}</p>}
      {order === null && !error && <p className="muted">{t.loading}</p>}
      {order && (
        <div className="card">
          <p>
            {t.order.summary} <strong>{t.plans.names[order.planId] ?? order.planId}</strong> ·{' '}
            {formatPrice(order.amountCents)} · {t.order.created} {formatDate(order.createdAt)}
          </p>
          {order.status === 'PENDING' && (
            <>
              <p>
                <span className="badge unactivated">{t.order.pending}</span>
              </p>
              <Payment orderId={order.id} current={order.crypto ?? null} onChanged={reload} />
              <button type="button" className="button secondary" onClick={reload}>
                {t.order.refresh}
              </button>
            </>
          )}
          {order.status === 'PAID' && (
            <>
              <p>
                <span className="badge active">{t.order.paid}</span> {formatDate(order.paidAt)}
              </p>
              <p>
                {t.order.yourKey} <code className="key">{order.licenseKey}</code>
              </p>
              <Link to="/licenses">{t.order.toLicenses}</Link>
            </>
          )}
          {order.status === 'FAILED' && (
            <p>
              <span className="badge banned">{t.order.failed}</span> —{' '}
              <Link to="/">{t.order.retry}</Link>
            </p>
          )}
        </div>
      )}
    </section>
  );
}
