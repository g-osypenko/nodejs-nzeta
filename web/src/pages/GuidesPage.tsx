import type { ReactElement } from 'react';
import { NavLink, useParams } from 'react-router';
import { GuideBlock } from '../GuideBlock';
import { GUIDES } from '../guides';
import { useI18n } from '../i18n';

/**
 * /guides and /guides/:slug — the list on the left, the selected guide (video + text) in the
 * centre. The structure of a guide will follow the real material; GUIDES holds placeholders.
 */
export function GuidesPage(): ReactElement {
  const { slug } = useParams();
  const { lang, t } = useI18n();
  const guide = GUIDES.find((g) => g.slug === slug) ?? (slug === undefined ? GUIDES[0] : undefined);

  return (
    <div className="guides">
      <aside className="guides-nav" aria-label={t.guides.list}>
        <p className="guides-nav-title">{t.guides.list}</p>
        <ul>
          {GUIDES.map((g, i) => (
            <li key={g.slug}>
              <NavLink
                to={`/guides/${g.slug}`}
                className={({ isActive }) =>
                  isActive || (slug === undefined && i === 0) ? 'active' : undefined
                }
              >
                {g.title[lang]}
              </NavLink>
            </li>
          ))}
        </ul>
      </aside>
      <article className="guide">
        {guide ? (
          <>
            <h1>{guide.title[lang]}</h1>
            {guide.blocks[lang].map((b, i) => (
              <GuideBlock key={i} block={b} soon={t.guides.videoSoon} />
            ))}
          </>
        ) : (
          <p className="muted">{t.guides.notFound}</p>
        )}
      </article>
    </div>
  );
}
