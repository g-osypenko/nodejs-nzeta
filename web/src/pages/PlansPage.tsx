import { useEffect, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { api, describeError, type Plan, type Tier } from '../api';
import icon from '../assets/nzeta-icon.svg';
import { useAuth } from '../auth';
import { useI18n } from '../i18n';
import { DISCORD_INVITE } from '../links';
import { SHOWCASE } from '../media';
import { READY_MODELS } from '../models';
import { InteractiveMenu } from './InteractiveMenu';
import { useReveal } from '../reveal';

/**
 * Media frame between the hero and the plans. While you scroll past it, the frame grows from a
 * card to full width (CSS scroll-driven animation; a static frame where unsupported). Until the
 * video is shot (web/src/media.ts), a quiet placeholder with the breathing zeta stands in.
 */
function Showcase(): ReactElement {
  const { t } = useI18n();
  return (
    <section className="showcase" aria-label={t.showcase.soon}>
      <div className="showcase-frame">
        {SHOWCASE.video ? (
          <video
            src={SHOWCASE.video}
            {...(SHOWCASE.poster ? { poster: SHOWCASE.poster } : {})}
            autoPlay
            muted
            loop
            playsInline
          />
        ) : (
          <div className="showcase-placeholder">
            <img src={icon} alt="" className="zeta-breath" width="160" height="160" />
            <p className="muted">{t.showcase.soon}</p>
          </div>
        )}
      </div>
    </section>
  );
}

type Period = 30 | 90;

/** Plans of one product for the chosen term, plus its monthly plan to show the quarterly saving. */
interface TierOffer {
  tier: Tier;
  plan: Plan;
  monthly: Plan | undefined;
}

function offersFor(plans: Plan[], period: Period): TierOffer[] {
  const onSale = plans.filter((p) => p.status === 'ON_SALE' && p.kind === 'SUBSCRIPTION');
  const tiers = [...new Set(onSale.map((p) => p.tier))];
  return tiers.flatMap((tier) => {
    const plan = onSale.find((p) => p.tier === tier && p.durationDays === period);
    const monthly = onSale.find((p) => p.tier === tier && p.durationDays === 30);
    return plan ? [{ tier, plan, monthly }] : [];
  });
}

/** Whole-percent saving of a longer term against paying month by month. */
function savingPercent(plan: Plan, monthly: Plan | undefined): number | null {
  if (!monthly || plan.id === monthly.id || plan.priceCents === null) return null;
  if (monthly.priceCents === null || plan.durationDays === null) return null;
  const months = plan.durationDays / 30;
  const pct = Math.round((1 - plan.priceCents / (monthly.priceCents * months)) * 100);
  return pct > 0 ? pct : null;
}

export function PlansPage(): ReactElement {
  const { user } = useAuth();
  const { t, formatPrice } = useI18n();
  const navigate = useNavigate();
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [period, setPeriod] = useState<Period>(30);
  const [failure, setFailure] = useState<unknown>(null);
  const [buying, setBuying] = useState<string | null>(null);
  // "Buy" opens a step in the card first: what the product includes (every ready model for Ready Engine).
  const [step, setStep] = useState<Tier | null>(null);
  const reveal = useReveal();

  useEffect(() => {
    api.plans().then(setPlans).catch(setFailure);
  }, []);

  const buy = async (planId: string): Promise<void> => {
    if (user === null) {
      await navigate(`/login?next=${encodeURIComponent('/')}`);
      return;
    }
    setBuying(planId);
    setFailure(null);
    try {
      // One key per click: a retried request (double click, flaky network) returns the same order.
      const order = await api.createOrder(planId, crypto.randomUUID());
      await navigate(`/orders/${order.id}`);
    } catch (e) {
      setFailure(e);
    } finally {
      setBuying(null);
    }
  };

  const error = failure === null ? null : describeError(failure, t.errors);
  const offers = plans === null ? [] : offersFor(plans, period);
  const lifetime = plans?.find((p) => p.kind === 'LIFETIME');

  return (
    <>
      <section className="hero">
        <h1 className="hero-title">{t.hero.title}</h1>
        <p className="lead">{t.hero.lead}</p>
        <div className="hero-actions">
          <a href="#plans" className="button">
            {t.hero.cta}
          </a>
          {/* GET /download → the current loader build (the same link as in the letters) */}
          <a href="/download" className="button secondary" download>
            {t.download}
          </a>
        </div>
        <span className="scroll-cue" aria-hidden="true">
          {t.hero.scroll}
        </span>
      </section>

      <Showcase />

      <section id="plans" className="plans">
        <h2 className="section-title reveal" ref={reveal}>
          {t.plans.title}
        </h2>
        <p className="lead reveal" ref={reveal}>
          {t.plans.lead}
        </p>
        {/* A free 1-day Ready Engine key by a Discord ticket (owner 2026-12-10; issued in the admin page) */}
        <p className="trial-note reveal" ref={reveal}>
          {t.plans.trialBefore}{' '}
          <a href={DISCORD_INVITE} target="_blank" rel="noopener noreferrer">
            {t.plans.trialLink}
          </a>{' '}
          {t.plans.trialAfter}
        </p>
        <div className="period-toggle" role="group" aria-label={t.plans.period}>
          {([30, 90] as const).map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={period === p}
              className={period === p ? 'active' : ''}
              onClick={() => setPeriod(p)}
            >
              {p === 30 ? t.plans.month : t.plans.quarter}
            </button>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
        {plans === null && !error && <p className="muted">{t.loading}</p>}
        {/* key={period}: the month/quarter toggle builds the cards anew. A browser page translator
            (Chrome/Yandex "Translate this page") swaps React's text nodes for its own <font>
            wrappers; updating those cards in place crashed the page with "removeChild: the node
            to be removed is not a child of this node" (a visitor, 2026-12-10). */}
        <div className="grid" key={period}>
          {offers.map(({ tier, plan, monthly }, i) => {
            const saving = savingPercent(plan, monthly);
            const months = (plan.durationDays ?? 30) / 30;
            return (
              <article
                key={tier}
                className="card plan reveal"
                ref={reveal}
                style={{ transitionDelay: `${i * 80}ms` }}
              >
                <h3>{t.plans.tiers[tier]}</h3>
                <p className="price">{formatPrice(plan.priceCents ?? 0)}</p>
                {/* Text that comes and goes sits in its own element, never as a bare text node
                    (the page translator note above the grid). */}
                <p className="muted">
                  {months > 1 && (
                    <span>{t.plans.perMonth(formatPrice((plan.priceCents ?? 0) / months))}</span>
                  )}
                  {saving !== null && <span className="save">{` ${t.plans.save(saving)}`}</span>}
                </p>
                <p className="muted">{t.plans.days(plan.durationDays ?? 0)}</p>
                {step === tier ? (
                  <div className="plan-step">
                    {tier === 'READY_ENGINE' ? (
                      <>
                        <p>{t.plans.readyIncludes}</p>
                        <p className="muted small">{t.plans.allModels}</p>
                        <ul className="service-grid models" aria-label={t.plans.allModels}>
                          {READY_MODELS.map((m) => (
                            <li key={m.id} className="service-tile selected">
                              <img src={icon} alt="" className="service-logo" />
                              <span className="service-name">{m.id}</span>
                              <span className="service-meta">{t.plans.modelSoon}</span>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : (
                      <p className="warning">{t.plans.engineOnly}</p>
                    )}
                    <div className="plan-actions">
                      <button
                        type="button"
                        className="button"
                        disabled={buying !== null}
                        onClick={() => void buy(plan.id)}
                      >
                        {buying === plan.id ? t.plans.buying : t.plans.toPayment}
                      </button>
                      <button
                        type="button"
                        className="button secondary"
                        disabled={buying !== null}
                        onClick={() => setStep(null)}
                      >
                        {t.plans.back}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="button"
                    disabled={buying !== null}
                    onClick={() => setStep(tier)}
                  >
                    {t.plans.buy}
                  </button>
                )}
              </article>
            );
          })}
          {lifetime && (
            <article className="card plan soon reveal" ref={reveal} aria-disabled="true">
              <h3>
                {t.plans.lifetime} · {t.plans.tiers[lifetime.tier]}
              </h3>
              <p className="price">{t.plans.soon}</p>
              <p className="muted">{t.plans.lifetimeNote}</p>
              <button type="button" className="button" disabled>
                {t.plans.soon}
              </button>
            </article>
          )}
        </div>
      </section>

      <InteractiveMenu />
    </>
  );
}
