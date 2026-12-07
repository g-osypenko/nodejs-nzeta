import { useState, type ReactElement } from 'react';
import { useI18n } from './i18n';

/** Copies `text` to the clipboard; the label says so once done. */
export function CopyButton({ text }: { text: string }): ReactElement {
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
