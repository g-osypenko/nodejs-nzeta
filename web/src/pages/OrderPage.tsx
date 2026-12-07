import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Link, useParams } from 'react-router';
import { api, describeError, type CryptoInvoice, type CryptoMethod } from '../api';
import { useI18n } from '../i18n';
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

/** Network choice → address and exact amount; the order page polls until the key arrives. */
function CryptoPayment({ orderId }: { orderId: string }): ReactElement {
  const { t } = useI18n();
  const [methods, setMethods] = useState<CryptoMethod[] | null>(null);
  const [invoice, setInvoice] = useState<CryptoInvoice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  useEffect(() => {
    api.cryptoMethods().then(setMethods).catch(setFailure);
  }, []);

  const choose = async (method: string): Promise<void> => {
    setBusy(method);
    setFailure(null);
    try {
      setInvoice(await api.cryptoInvoice(orderId, method));
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(null);
    }
  };

  const network = invoice ? (t.order.networkNames[invoice.method] ?? invoice.method) : '';
  if (methods?.length === 0) return <p className="muted">{t.order.paymentsOff}</p>;
  return (
    <div className="crypto-pay">
      <p className="muted">{t.order.pendingNote}</p>
      <p>{t.order.payWith}</p>
      <div className="period-toggle" role="group" aria-label={t.order.payWith}>
        {methods?.map((m) => (
          <button
            key={m.id}
            type="button"
            aria-pressed={invoice?.method === m.id}
            className={invoice?.method === m.id ? 'active' : ''}
            disabled={busy !== null}
            onClick={() => void choose(m.id)}
          >
            {t.order.networkNames[m.id] ?? m.network}
          </button>
        ))}
      </div>
      {failure !== null && <p className="error">{describeError(failure, t.errors)}</p>}
      {invoice && (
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
          <p className="muted">{t.order.feesNote}</p>
          <p className="muted">{t.order.waiting}</p>
          {invoice.address.startsWith('FAKE-') && (
            <p className="muted">
              {t.order.devPay}{' '}
              <code>
                npm run dev:pay-crypto -- {invoice.id} {invoice.method} {invoice.amount}
              </code>
            </p>
          )}
        </div>
      )}
    </div>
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
              <CryptoPayment orderId={order.id} />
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
