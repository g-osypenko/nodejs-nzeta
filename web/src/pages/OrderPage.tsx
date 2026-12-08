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
import { CARD_LOGO_BOXES, CARD_LOGOS, NETWORK_LOGOS } from '../card-logos';
import { CopyButton } from '../CopyButton';
import { DiscordIcon } from '../DiscordIcon';
import { GuideBlock } from '../GuideBlock';
import { CRYPTO_GUIDE_SLUG, GUIDES } from '../guides';
import { DISCORD_INVITE } from '../links';
import { useAuthed } from './useAuthed';

const POLL_MS = 10_000;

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
 * "PayPal (USA)" → PayPal, note USA. A part in brackets that is not a region names the service the
 * buyer meets: "Stix (MoonPay)" → MoonPay, note Stix.
 */
function splitServiceName(full: string): { name: string; note: string | null } {
  const { main, bracket } = splitBracket(full);
  if (bracket === null) return { name: main, note: null };
  return /^[A-Z/ ]+$/.test(bracket) ? { name: main, note: bracket } : { name: bracket, note: main };
}

/** "TRON (TRC-20)" → main TRON, bracket TRC-20. */
function splitBracket(full: string): { main: string; bracket: string | null } {
  const m = /^(.+?)\s*\(([^)]+)\)\s*$/.exec(full);
  return m?.[1] && m[2] ? { main: m[1], bracket: m[2] } : { main: full, bracket: null };
}

/** A logo in the text colour; a plain card icon when asked, a monogram when there is no logo. */
function ServiceLogo({
  path,
  box,
  name,
  cardIcon = false,
}: {
  path: string | undefined;
  box?: string | undefined;
  name: string;
  cardIcon?: boolean;
}): ReactElement {
  if (path) {
    return (
      <svg
        className={box ? 'service-logo wide' : 'service-logo'}
        viewBox={box ?? '0 0 24 24'}
        aria-hidden="true"
        focusable="false"
      >
        <path d={path} fill="currentColor" />
      </svg>
    );
  }
  if (cardIcon) {
    return (
      <svg
        className="service-logo"
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
        <path d="M2.5 9.5h19M6 15h4" />
      </svg>
    );
  }
  return (
    <span className="service-logo monogram" aria-hidden="true">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * Card first: one button; it opens a grid of payment services, each at its own price (the
 * gateway's fee differs by service), and a tile opens that service's page. Once started, the order
 * shows the card invoice and the buyer can choose again.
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
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<CardOption[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  // Fake provider: no page to open, the dev command is shown instead.
  const [fake, setFake] = useState<CryptoInvoice | null>(null);
  const partial = (fake ?? current)?.status === 'PARTIAL';

  // The list (and its call to the gateway) only once the buyer chose to pay by card.
  useEffect(() => {
    if (!open || partial) return;
    api.cardOptions(orderId).then(setOptions).catch(setFailure);
  }, [open, orderId, partial]);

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
      {invoice && <p className="muted">{t.order.cardStarted(invoice.amount)}</p>}
      {!open ? (
        <>
          <button type="button" className="button" onClick={() => setOpen(true)}>
            {invoice ? t.order.cardAgain : t.order.payByCard}
          </button>
          <p className="muted small">{t.order.cardNote}</p>
          <p className="muted small">{t.order.cardRegions}</p>
        </>
      ) : (
        <>
          <p>
            <strong>{t.order.cardTitle}</strong>
          </p>
          <p className="muted small">{t.order.cardChoose}</p>
          <p className="muted small">{t.order.cardRegions}</p>
          {options === null && failure === null && <p className="muted">{t.loading}</p>}
          {options?.length === 0 && <p className="muted">{t.order.cardNone}</p>}
          {options && options.length > 0 && (
            <div className="service-grid">
              {options.map((o) => {
                // PayGate calls the plain card service "Stix": buyers look for "card".
                const { name, note } =
                  o.provider === 'creditcard'
                    ? { name: t.order.cardAny, note: o.name }
                    : splitServiceName(o.name);
                return (
                  <button
                    key={o.provider}
                    type="button"
                    className={`service-tile${busy === o.provider ? ' busy' : ''}`}
                    disabled={busy !== null}
                    aria-label={`${o.name}, $${o.amount}`}
                    onClick={() => void start(o.provider)}
                  >
                    <ServiceLogo
                      path={CARD_LOGOS[o.provider]}
                      box={CARD_LOGO_BOXES[o.provider]}
                      name={name}
                      cardIcon={o.provider === 'creditcard'}
                    />
                    <span className="service-name">{name}</span>
                    <span className="service-meta">
                      {note && <>{note} · </>}${o.amount}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </>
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
  // "sol_usdc" → "USDC": the coin to send.
  const token = invoice ? (invoice.method.split('_')[1] ?? 'usdt').toUpperCase() : '';
  const tron = invoice?.method === 'trc20_usdt';

  if (invoice?.status === 'PARTIAL') {
    return (
      <div className="crypto-pay">
        <div className="invoice">
          <p>{t.order.partial(invoice.received, invoice.amount, token)}</p>
          <p>
            {t.order.sendRest}{' '}
            <strong className="amount">
              {invoice.remaining} {token}
            </strong>{' '}
            <CopyButton text={invoice.remaining} /> {t.order.sameAddress}
          </p>
          <p>
            <code className="key">{invoice.address}</code> <CopyButton text={invoice.address} />
          </p>
          <p className="warning">{t.order.onlyNetwork(network, token)}</p>
          {tron && Number(invoice.remaining) < 10 && <p className="warning">{t.order.tronTopUp}</p>}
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
      <CryptoGuide />
      <p>{t.order.payWith}</p>
      <div className="service-grid networks" role="group" aria-label={t.order.payWith}>
        {methods.map((m) => {
          const { main, bracket } = splitBracket(t.order.networkNames[m.id] ?? m.network);
          const selected = !expired && invoice?.method === m.id;
          return (
            <button
              key={m.id}
              type="button"
              aria-pressed={selected}
              className={`service-tile${selected ? ' selected' : ''}${busy === m.id ? ' busy' : ''}`}
              disabled={busy !== null}
              onClick={() => void choose(m.id)}
            >
              <ServiceLogo path={NETWORK_LOGOS[m.id]} name={main} />
              <span className="service-name">{main}</span>
              <span className="service-meta">
                {bracket && <>{bracket} · </>}
                {m.token}
                {m.id === 'trc20_usdt' && <> · {t.order.higherFee}</>}
              </span>
            </button>
          );
        })}
      </div>
      {failure !== null && <p className="error">{describeError(failure, t.errors)}</p>}
      {invoice && !expired && (
        <div className="invoice">
          <p>
            {t.order.send}{' '}
            <strong className="amount">
              {invoice.amount} {token}
            </strong>{' '}
            <CopyButton text={invoice.amount} />
          </p>
          <p>
            {t.order.to} <code className="key">{invoice.address}</code>{' '}
            <CopyButton text={invoice.address} />
          </p>
          <p className="warning">{t.order.onlyNetwork(network, token)}</p>
          {tron && <p className="warning">{t.order.tronNote}</p>}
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
      <p className="pay-help">
        <DiscordIcon />
        <span>
          {t.order.payHelp}{' '}
          <a href={DISCORD_INVITE} target="_blank" rel="noopener noreferrer">
            {t.order.payHelpLink}
          </a>
        </span>
      </p>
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

/** "No crypto?": the step-by-step guide, folded, right where the buyer pays (also on /guides). */
function CryptoGuide(): ReactElement | null {
  const { lang, t } = useI18n();
  const guide = GUIDES.find((g) => g.slug === CRYPTO_GUIDE_SLUG);
  if (!guide) return null;
  return (
    <details className="crypto-guide">
      <summary>{t.order.noCrypto}</summary>
      <div className="guide">
        {guide.blocks[lang].map((b, i) => (
          <GuideBlock key={i} block={b} soon={t.guides.videoSoon} />
        ))}
      </div>
    </details>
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
            {t.order.summary} <strong>{t.plans.names[order.planId] ?? order.planId}</strong>
            {order.model && (
              <>
                {' '}
                · {t.order.model} <strong>{order.model}</strong>
              </>
            )}{' '}
            · {formatPrice(order.amountCents)} · {t.order.created} {formatDate(order.createdAt)}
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
