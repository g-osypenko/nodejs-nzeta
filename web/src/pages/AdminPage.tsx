import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import {
  api,
  describeError,
  type AdminLicense,
  type AdminUser,
  type ExtraPayment,
  type License,
  type Tier,
} from '../api';
import { useAuth } from '../auth';
import { CopyButton } from '../CopyButton';
import { useI18n } from '../i18n';
import { READY_MODELS } from '../models';

/**
 * Admin page (role ADMIN; the server checks every call): find an order for support, manage keys,
 * issue a key by hand, mark refunds. The tab and the open order live in the URL, so a link to
 * `/admin?tab=orders&order=<id>` opens that order.
 */

const TABS = ['orders', 'licenses', 'issue', 'refunds'] as const;
type Tab = (typeof TABS)[number];

/** A key the buyer quotes: two or three letters and a dash (EN-, RE-, OW-, APP-…). */
const KEY_LIKE = /^[a-z]{2,3}-/i;

interface Loaded<T> {
  data: T | null;
  error: unknown;
  reload: () => void;
}

/** Loads on mount and whenever `deps` change; `reload` asks again. */
function useLoad<T>(load: () => Promise<T>, deps: unknown[]): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    load()
      .then((value) => {
        if (!cancelled) setData(value);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e);
      });
    return (): void => {
      cancelled = true;
    };
    // `load` is recreated on every render; `deps` carries what it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, ...deps]);
  return { data, error, reload: () => setAttempt((n) => n + 1) };
}

function ErrorLine({ error }: { error: unknown }): ReactElement | null {
  const { t } = useI18n();
  if (error === null) return null;
  return (
    <p className="error" role="alert">
      {describeError(error, t.errors)}
    </p>
  );
}

const ORDER_BADGE: Record<string, string> = {
  PAID: 'active',
  PENDING: 'unactivated',
  FAILED: 'banned',
};

/** Product and ready model in one short label: "Ready Engine · OW". */
function useProductLabel(): (tier: Tier, model: string | null) => string {
  const { t } = useI18n();
  return (tier, model) => `${t.plans.tiers[tier]}${model ? ` · ${model}` : ''}`;
}

/** Ban and HWID reset, each after a confirmation; `onChanged` reloads what shows the license. */
function LicenseActions({
  license,
  onChanged,
}: {
  license: License;
  onChanged: () => void;
}): ReactElement {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (ask: string, action: () => Promise<License>): Promise<void> => {
    if (!window.confirm(ask)) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="admin-actions">
      {license.status !== 'BANNED' && (
        <button
          type="button"
          className="button secondary small danger"
          disabled={busy}
          onClick={() => void run(t.admin.confirmBan(license.key), () => api.admin.ban(license.id))}
        >
          {t.admin.ban}
        </button>
      )}
      {license.hwid !== null && (
        <button
          type="button"
          className="button secondary small"
          disabled={busy}
          onClick={() =>
            void run(t.admin.confirmReset(license.key), () => api.admin.resetHwid(license.id))
          }
        >
          {t.admin.resetHwid}
        </button>
      )}
      <ErrorLine error={error} />
    </span>
  );
}

/** Everything about one order: buyer, license (with actions), every invoice and transaction. */
function OrderDetails({ id, onClose }: { id: string; onClose: () => void }): ReactElement {
  const { t, formatDate, formatPrice } = useI18n();
  const product = useProductLabel();
  const { data: order, error, reload } = useLoad(() => api.admin.order(id), [id]);

  return (
    <div className="card admin-panel">
      <div className="admin-panel-head">
        <h2>{t.admin.orderTitle}</h2>
        <button type="button" className="button secondary small" onClick={onClose}>
          {t.admin.close}
        </button>
      </div>
      <ErrorLine error={error} />
      {order === null && error === null && <p className="muted">{t.loading}</p>}
      {order && (
        <>
          <p>
            <code>{order.id}</code> <CopyButton text={order.id} />
          </p>
          <p>
            {order.ownerEmail} · {t.plans.names[order.planId] ?? order.planId}
            {order.model && ` · ${order.model}`} · {formatPrice(order.amountCents)} ·{' '}
            <span className={`badge ${ORDER_BADGE[order.status] ?? ''}`}>
              {t.admin.orderStatus[order.status]}
            </span>
          </p>
          <p className="muted small">
            {t.admin.colCreated}: {formatDate(order.createdAt)}
            {order.paidAt && ` · ${t.admin.paidAt}: ${formatDate(order.paidAt)}`}
          </p>

          <h3>{t.admin.license}</h3>
          {order.license ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t.admin.colKey}</th>
                    <th>{t.admin.colProduct}</th>
                    <th>{t.admin.colStatus}</th>
                    <th>{t.admin.colDevice}</th>
                    <th>{t.admin.colValid}</th>
                    <th>{t.admin.colActions}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>
                      <code>{order.license.key}</code>
                    </td>
                    <td>{product(order.license.tier, order.license.model)}</td>
                    <td>
                      <span className={`badge ${order.license.status.toLowerCase()}`}>
                        {t.licenses.status[order.license.status]}
                      </span>
                    </td>
                    <td>{order.license.hwid ?? '—'}</td>
                    <td>
                      {order.license.expiresAt
                        ? formatDate(order.license.expiresAt)
                        : t.licenses.afterActivation(order.license.durationDays)}
                    </td>
                    <td>
                      <LicenseActions license={order.license} onChanged={reload} />
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">{t.admin.noLicense}</p>
          )}

          <h3>{t.admin.invoices}</h3>
          {order.invoices.length === 0 && <p className="muted">{t.admin.noInvoices}</p>}
          {order.invoices.map((i) => (
            <div key={i.id} className="admin-invoice">
              <p>
                <strong>
                  {i.method === 'card'
                    ? t.admin.card
                    : (t.order.networkNames[i.method] ?? i.method)}
                </strong>{' '}
                · {t.admin.invoiceStatus[i.status] ?? i.status} · {t.admin.colAmount} {i.amount} ·{' '}
                {t.admin.colReceived} {i.received}
                {i.remaining !== '0' && ` · ${t.admin.remaining} ${i.remaining}`}
                {i.refunded !== '0' && ` · ${t.admin.colRefunded} ${i.refunded}`}
              </p>
              <p className="muted small">
                <code>{i.address}</code> <CopyButton text={i.address} />
                {i.refundNote && ` · ${i.refundNote}`}
              </p>
              {i.receipts.length > 0 && (
                <ul className="admin-receipts">
                  {i.receipts.map((r) => (
                    <li key={r.txid}>
                      <code>{r.txid}</code> · {r.amount} · {formatDate(r.receivedAt)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function OrdersTab({
  openId,
  setOpenId,
}: {
  openId: string | null;
  setOpenId: (id: string | null) => void;
}): ReactElement {
  const { t, formatDate, formatPrice } = useI18n();
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [filter, setFilter] = useState<{ key?: string; email?: string; status?: string }>({});
  const { data: orders, error } = useLoad(() => api.admin.orders(filter), [filter]);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const q = text.trim();
    setFilter({
      ...(q === '' ? {} : KEY_LIKE.test(q) ? { key: q } : { email: q }),
      ...(status === '' ? {} : { status }),
    });
  };

  return (
    <>
      {openId && <OrderDetails id={openId} onClose={() => setOpenId(null)} />}
      <form className="admin-form" onSubmit={submit}>
        <input
          type="search"
          value={text}
          placeholder={t.admin.searchOrders}
          aria-label={t.admin.searchOrders}
          onChange={(e) => setText(e.target.value)}
        />
        <select
          value={status}
          aria-label={t.admin.colStatus}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{t.admin.anyStatus}</option>
          {(['PENDING', 'PAID', 'FAILED'] as const).map((s) => (
            <option key={s} value={s}>
              {t.admin.orderStatus[s]}
            </option>
          ))}
        </select>
        <button type="submit" className="button">
          {t.admin.search}
        </button>
      </form>
      <ErrorLine error={error} />
      {orders === null && error === null && <p className="muted">{t.loading}</p>}
      {orders?.length === 0 && <p className="muted">{t.admin.empty}</p>}
      {orders && orders.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.admin.colCreated}</th>
                <th>{t.admin.colBuyer}</th>
                <th>{t.admin.colPlan}</th>
                <th>{t.admin.colAmount}</th>
                <th>{t.admin.colStatus}</th>
                <th>{t.admin.colKey}</th>
                <th>{t.admin.colReceived}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} className={o.id === openId ? 'current' : undefined}>
                  <td>{formatDate(o.createdAt)}</td>
                  <td>{o.ownerEmail}</td>
                  <td>
                    {t.plans.names[o.planId] ?? o.planId}
                    {o.model && ` · ${o.model}`}
                  </td>
                  <td>{formatPrice(o.amountCents)}</td>
                  <td>
                    <span className={`badge ${ORDER_BADGE[o.status] ?? ''}`}>
                      {t.admin.orderStatus[o.status]}
                    </span>
                  </td>
                  <td>{o.licenseKey ? <code>{o.licenseKey}</code> : '—'}</td>
                  <td>{o.cryptoReceived === '0' ? '—' : o.cryptoReceived}</td>
                  <td>
                    <button
                      type="button"
                      className="button secondary small"
                      onClick={() => {
                        setOpenId(o.id);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                    >
                      {t.admin.open}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function LicensesTab(): ReactElement {
  const { t, formatDate } = useI18n();
  const product = useProductLabel();
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState('');
  const [filter, setFilter] = useState<{ email?: string; status?: string }>({});
  const { data: licenses, error, reload } = useLoad(() => api.admin.licenses(filter), [filter]);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const q = email.trim();
    setFilter({ ...(q === '' ? {} : { email: q }), ...(status === '' ? {} : { status }) });
  };

  return (
    <>
      <form className="admin-form" onSubmit={submit}>
        <input
          type="search"
          value={email}
          placeholder={t.admin.ownerEmail}
          aria-label={t.admin.ownerEmail}
          onChange={(e) => setEmail(e.target.value)}
        />
        <select
          value={status}
          aria-label={t.admin.colStatus}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{t.admin.anyStatus}</option>
          {(['UNACTIVATED', 'ACTIVE', 'BANNED'] as const).map((s) => (
            <option key={s} value={s}>
              {t.licenses.status[s]}
            </option>
          ))}
        </select>
        <button type="submit" className="button">
          {t.admin.search}
        </button>
      </form>
      <ErrorLine error={error} />
      {licenses === null && error === null && <p className="muted">{t.loading}</p>}
      {licenses?.length === 0 && <p className="muted">{t.admin.empty}</p>}
      {licenses && licenses.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.admin.colKey}</th>
                <th>{t.admin.colOwner}</th>
                <th>{t.admin.colProduct}</th>
                <th>{t.admin.colStatus}</th>
                <th>{t.admin.colDevice}</th>
                <th>{t.admin.colValid}</th>
                <th>{t.admin.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {licenses.map((l: AdminLicense) => (
                <tr key={l.id}>
                  <td>
                    <code>{l.key}</code>
                  </td>
                  <td>{l.ownerEmail ?? '—'}</td>
                  <td>{product(l.tier, l.model)}</td>
                  <td>
                    <span className={`badge ${l.status.toLowerCase()}`}>
                      {t.licenses.status[l.status]}
                    </span>
                  </td>
                  <td>{l.hwid ?? '—'}</td>
                  <td>
                    {l.expiresAt
                      ? formatDate(l.expiresAt)
                      : t.licenses.afterActivation(l.durationDays)}
                  </td>
                  <td>
                    <LicenseActions license={l} onChanged={reload} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** Keys just issued: one, or a batch with "copy all" and a .txt download (one key per line). */
function IssuedKeys({ keys, owner }: { keys: License[]; owner: AdminUser | null }): ReactElement {
  const { t } = useI18n();
  const product = useProductLabel();
  const [first] = keys;
  if (!first) return <p className="muted">{t.admin.empty}</p>;
  const text = keys.map((k) => k.key).join('\n');
  const file = `keys-${first.model ?? first.tier.toLowerCase()}-${first.durationDays}d-${new Date()
    .toISOString()
    .slice(0, 10)}.txt`;
  return (
    <div className="card admin-panel">
      <p>
        {keys.length === 1 ? t.admin.issued : t.admin.issuedMany(keys.length)}{' '}
        <CopyButton text={text} />{' '}
        {keys.length > 1 && (
          <a
            className="button secondary small"
            href={`data:text/plain;charset=utf-8,${encodeURIComponent(`${text}\n`)}`}
            download={file}
          >
            {t.admin.download}
          </a>
        )}
      </p>
      <pre className="admin-keys">{text}</pre>
      <p className="muted small">
        {product(first.tier, first.model)} · {t.licenses.afterActivation(first.durationDays)} ·{' '}
        {owner ? owner.email : t.admin.noOwner}
      </p>
    </div>
  );
}

function IssueTab(): ReactElement {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  // undefined = not chosen yet, null = a key without an owner.
  const [owner, setOwner] = useState<AdminUser | null | undefined>(undefined);
  const [tier, setTier] = useState<Tier>('ENGINE');
  const [model, setModel] = useState<string>('');
  const [days, setDays] = useState('30');
  // Without an owner several keys can be issued at once (giveaways, resellers).
  const [count, setCount] = useState('1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [issued, setIssued] = useState<{ keys: License[]; owner: AdminUser | null } | null>(null);

  const find = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    try {
      setUsers(await api.admin.users(email.trim()));
    } catch (err) {
      setError(err);
    }
  };

  const issue = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (owner === undefined) return;
    setBusy(true);
    setError(null);
    const common = {
      tier,
      model: tier === 'READY_ENGINE' && model !== '' ? model : null,
      durationDays: Number(days),
    };
    try {
      const keys =
        owner === null
          ? await api.admin.issueBatch({ ...common, count: Number(count) })
          : [await api.admin.issue({ ...common, userId: owner.id })];
      setIssued({ keys, owner });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-issue">
      <h3>1. {t.admin.issueOwner}</h3>
      <form className="admin-form" onSubmit={(e) => void find(e)}>
        <input
          type="search"
          value={email}
          placeholder={t.admin.ownerEmail}
          aria-label={t.admin.ownerEmail}
          onChange={(e) => setEmail(e.target.value)}
        />
        <button type="submit" className="button secondary">
          {t.admin.search}
        </button>
      </form>
      <div className="admin-choices">
        <button
          type="button"
          className={`service-tile${owner === null ? ' selected' : ''}`}
          aria-pressed={owner === null}
          onClick={() => setOwner(null)}
        >
          <span className="service-name">{t.admin.noOwner}</span>
          <span className="service-meta">{t.admin.noOwnerNote}</span>
        </button>
        {users?.map((u) => (
          <button
            key={u.id}
            type="button"
            className={`service-tile${owner?.id === u.id ? ' selected' : ''}`}
            aria-pressed={owner?.id === u.id}
            onClick={() => setOwner(u)}
          >
            <span className="service-name">{u.email}</span>
            <span className="service-meta">{t.admin.keysCount(u.licenseCount)}</span>
          </button>
        ))}
      </div>
      {users?.length === 0 && <p className="muted">{t.admin.empty}</p>}

      <h3>2. {t.admin.colProduct}</h3>
      <form className="admin-form" onSubmit={(e) => void issue(e)}>
        <select
          value={tier}
          aria-label={t.admin.colProduct}
          onChange={(e) => setTier(e.target.value as Tier)}
        >
          <option value="ENGINE">{t.plans.tiers.ENGINE}</option>
          <option value="READY_ENGINE">{t.plans.tiers.READY_ENGINE}</option>
        </select>
        {tier === 'READY_ENGINE' && (
          <select
            value={model}
            aria-label={t.admin.model}
            onChange={(e) => setModel(e.target.value)}
          >
            <option value="">{t.admin.noModel}</option>
            {READY_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </select>
        )}
        <label className="admin-inline">
          {t.admin.days}
          <input
            type="number"
            min={1}
            max={3650}
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
        </label>
        {owner === null && (
          <label className="admin-inline">
            {t.admin.count}
            <input
              type="number"
              min={1}
              max={100}
              value={count}
              onChange={(e) => setCount(e.target.value)}
            />
          </label>
        )}
        <button type="submit" className="button" disabled={busy || owner === undefined}>
          {owner === null && Number(count) > 1 ? t.admin.issueMany(Number(count)) : t.admin.issue}
        </button>
      </form>
      {owner === undefined && <p className="muted small">{t.admin.chooseOwnerFirst}</p>}
      <ErrorLine error={error} />
      {issued && <IssuedKeys keys={issued.keys} owner={issued.owner} />}
    </div>
  );
}

/** One "to refund" row's inline form: amount (empty = everything left) and a note. */
function RefundForm({
  payment,
  onDone,
}: {
  payment: ExtraPayment;
  onDone: () => void;
}): ReactElement {
  const { t } = useI18n();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.admin.refund(payment.invoiceId, {
        amount: amount.trim() === '' ? null : amount.trim(),
        note: note.trim() === '' ? null : note.trim(),
      });
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="admin-form" onSubmit={(e) => void save(e)}>
      <input
        value={amount}
        inputMode="decimal"
        placeholder={t.admin.refundAmount(payment.extra)}
        aria-label={t.admin.refundAmount(payment.extra)}
        onChange={(e) => setAmount(e.target.value)}
      />
      <input
        value={note}
        placeholder={t.admin.refundNote}
        aria-label={t.admin.refundNote}
        onChange={(e) => setNote(e.target.value)}
      />
      <button type="submit" className="button small" disabled={busy}>
        {t.admin.save}
      </button>
      <ErrorLine error={error} />
    </form>
  );
}

function RefundsTab(): ReactElement {
  const { t, formatDate } = useI18n();
  const [minExtra, setMinExtra] = useState('1');
  const [applied, setApplied] = useState('1');
  const [marking, setMarking] = useState<string | null>(null);
  const { data: payments, error, reload } = useLoad(() => api.admin.extra(applied), [applied]);

  return (
    <>
      <p className="muted">{t.admin.refundsNote}</p>
      <form
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(minExtra.trim() === '' ? '0' : minExtra.trim());
        }}
      >
        <label className="admin-inline">
          {t.admin.minExtra}
          <input
            value={minExtra}
            inputMode="decimal"
            onChange={(e) => setMinExtra(e.target.value)}
          />
        </label>
        <button type="submit" className="button secondary">
          {t.admin.search}
        </button>
      </form>
      <ErrorLine error={error} />
      {payments === null && error === null && <p className="muted">{t.loading}</p>}
      {payments?.length === 0 && <p className="muted">{t.admin.nothingToRefund}</p>}
      {payments?.map((p) => (
        <div key={p.invoiceId} className="card admin-panel">
          <p>
            <strong>
              {p.extra} USDT {t.admin.toRefund}
            </strong>{' '}
            · {p.paidOrder ? t.admin.overpaid : t.admin.wholeAmount} ·{' '}
            {t.order.networkNames[p.method] ?? (p.method === 'card' ? t.admin.card : p.method)}
            {p.refunded !== '0' && ` · ${t.admin.colRefunded} ${p.refunded}`}
          </p>
          <p className="muted small">
            {p.ownerEmail} · {t.admin.colReceived} {p.received} / {p.amountDue} ·{' '}
            {formatDate(p.lastReceivedAt)} ·{' '}
            <Link to={`/admin?tab=orders&order=${p.orderId}`}>{t.admin.openOrder}</Link>
          </p>
          <p className="muted small">
            {t.admin.txFrom}{' '}
            {p.txids.map((tx) => (
              <code key={tx} className="admin-tx">
                {tx}
              </code>
            ))}
          </p>
          {marking === p.invoiceId ? (
            <RefundForm
              payment={p}
              onDone={() => {
                setMarking(null);
                reload();
              }}
            />
          ) : (
            <button
              type="button"
              className="button secondary small"
              onClick={() => setMarking(p.invoiceId)}
            >
              {t.admin.markRefunded}
            </button>
          )}
        </div>
      ))}
    </>
  );
}

export function AdminPage(): ReactElement {
  const { user, loading } = useAuth();
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((x) => x === params.get('tab')) ?? 'orders';
  const openId = params.get('order');

  if (loading) return <p className="muted">{t.loading}</p>;
  if (user === null) return <Navigate to={`/login?next=${encodeURIComponent('/admin')}`} replace />;
  if (user.role !== 'ADMIN') {
    return (
      <section>
        <h1>{t.admin.title}</h1>
        <p className="muted">{t.admin.onlyAdmin}</p>
      </section>
    );
  }

  return (
    <section className="admin">
      <h1>{t.admin.title}</h1>
      <div className="period-toggle admin-tabs" role="tablist" aria-label={t.admin.title}>
        {TABS.map((x) => (
          <button
            key={x}
            type="button"
            role="tab"
            aria-selected={tab === x}
            className={tab === x ? 'active' : ''}
            onClick={() => setParams({ tab: x })}
          >
            {t.admin.tabs[x]}
          </button>
        ))}
      </div>
      {tab === 'orders' && (
        <OrdersTab
          openId={openId}
          setOpenId={(id) =>
            setParams(id === null ? { tab: 'orders' } : { tab: 'orders', order: id })
          }
        />
      )}
      {tab === 'licenses' && <LicensesTab />}
      {tab === 'issue' && <IssueTab />}
      {tab === 'refunds' && <RefundsTab />}
    </section>
  );
}
