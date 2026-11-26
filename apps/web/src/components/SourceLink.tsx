import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router';
import { useInstance } from '../instance.ts';

/**
 * The way to the source code of what this instance runs, which the AGPL says
 * its users must be offered, for pages without the account menu: that menu has
 * its own item (AppShell.tsx).
 */
export function SourceLink() {
  const { t } = useTranslation('shell');
  const sourceUrl = useInstance()?.sourceUrl;
  if (!sourceUrl) return null;

  return (
    <a
      className="text-xs text-fg-muted underline underline-offset-4 hover:text-fg"
      href={sourceUrl}
      target="_blank"
      rel="noreferrer"
    >
      {t('userMenu.sourceCode')}
    </a>
  );
}

/**
 * A route around pages that guests see, with the link below each one. It sits
 * within the page's own bottom padding, so it adds no scrolling.
 */
export function SourceFooter() {
  return (
    <>
      <Outlet />
      <footer className="relative -mt-10 pb-4 text-center">
        <SourceLink />
      </footer>
    </>
  );
}
