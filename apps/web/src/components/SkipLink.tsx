import { useTranslation } from 'react-i18next';

/**
 * The first thing a keyboard reaches on a page with a header to get past: a
 * link to the page itself (WCAG 2.4.1), out of sight until it has focus. The
 * page's `<main>` has `id="main"` and `tabIndex={-1}` to take the focus.
 */
export function SkipLink() {
  const { t } = useTranslation('shell');
  return (
    <a
      href="#main"
      // Focus moves without the hash going into the address, which pages such as Settings read.
      onClick={(event) => {
        event.preventDefault();
        document.getElementById('main')?.focus();
      }}
      className="sr-only rounded-md border border-hairline bg-panel px-3 py-2 text-sm font-medium text-fg focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50"
    >
      {t('skipToContent')}
    </a>
  );
}
