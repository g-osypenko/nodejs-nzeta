import type { ReactElement } from 'react';
import icon from '../assets/nzeta-icon.svg';
import { useI18n } from '../i18n';

/**
 * Slot for the interactive menu, below the plans on the home page (it is large: placed first,
 * it would push the plans out of reach). A placeholder for now: replace the frame's content with
 * the menu; the section, its anchor (#menu) and the spacing around it stay.
 */
export function InteractiveMenu(): ReactElement {
  const { t } = useI18n();
  return (
    <section id="menu" className="menu-slot" aria-label={t.menu.title}>
      <div className="menu-slot-frame">
        <div className="showcase-placeholder">
          <img src={icon} alt="" className="zeta-breath" width="120" height="120" />
          <p>
            <strong>{t.menu.title}</strong>
          </p>
          <p className="muted">{t.menu.soon}</p>
        </div>
      </div>
    </section>
  );
}
