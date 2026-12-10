import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import banner from './assets/nzeta-banner.gif';
import { useAuth } from './auth';
import { LANGS, useI18n, type Lang } from './i18n';
import { DiscordIcon } from './DiscordIcon';
import { DISCORD_INVITE } from './links';

const LANG_NAMES: Record<Lang, string> = { uk: 'Українська', ru: 'Русский', en: 'English' };

function GlobeIcon(): ReactElement {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" className="icon">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
    </svg>
  );
}

/** Dropdown: globe + current language; closes on choice, outside click and Escape. */
function LanguageMenu(): ReactElement {
  const { lang, setLang, t } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return (): void => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="lang" ref={root}>
      <button
        type="button"
        className="lang-toggle"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t.langLabel}
        onClick={() => setOpen((o) => !o)}
      >
        <GlobeIcon />
        <span>{lang.toUpperCase()}</span>
        <span className="caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <ul className="lang-menu" role="listbox" aria-label={t.langLabel}>
          {LANGS.map((l) => (
            <li key={l} role="option" aria-selected={l === lang}>
              <button
                type="button"
                className={l === lang ? 'current' : undefined}
                onClick={() => {
                  setLang(l);
                  setOpen(false);
                }}
              >
                {LANG_NAMES[l]}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Layout(): ReactElement {
  const { user, logout } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();

  const onLogout = async (): Promise<void> => {
    await navigate('/');
    await logout();
  };

  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Neural Zeta">
          <img src={banner} alt="Neural Zeta" width="417" height="112" />
        </Link>
        <nav className="nav">
          <NavLink to="/guides">{t.nav.guides}</NavLink>
          <NavLink to="/" end>
            {t.nav.plans}
          </NavLink>
          {user && <NavLink to="/account">{t.nav.account}</NavLink>}
          {user?.role === 'ADMIN' && <NavLink to="/admin">{t.nav.admin}</NavLink>}
          <LanguageMenu />
          <a
            href={DISCORD_INVITE}
            className="icon-link"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Discord"
            title="Discord"
          >
            <DiscordIcon />
          </a>
          {user ? (
            <>
              <span className="muted user" title={user.role}>
                {user.email}
              </span>
              <button type="button" className="link" onClick={() => void onLogout()}>
                {t.nav.signOut}
              </button>
            </>
          ) : (
            <NavLink to="/login" className="button small">
              {t.nav.signIn}
            </NavLink>
          )}
        </nav>
      </header>
      <main className="content">
        <Outlet />
      </main>
      <footer className="footer">
        <p className="muted">{t.supportNote}</p>
        <a
          href={DISCORD_INVITE}
          className="button secondary support"
          target="_blank"
          rel="noopener noreferrer"
        >
          <DiscordIcon />
          {t.support}
        </a>
      </footer>
    </div>
  );
}
