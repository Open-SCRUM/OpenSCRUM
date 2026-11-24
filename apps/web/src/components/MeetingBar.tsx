import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { cn } from '@/lib/utils';
import type { MeetingType } from './meeting-types.ts';
import { MeetingTile } from './MeetingTile.tsx';

/**
 * Where a meeting bar goes when the page is inside the app shell: the shell's
 * own header, which is slim on a meeting's page (see AppShell). Null outside
 * the shell, for example for a guest, where the bar is a header of its own.
 */
export const MeetingBarSlot = createContext<HTMLElement | null>(null);

export type Crumb = {
  label: string;
  /** Where the crumb leads; a crumb without one is plain text. */
  to?: string;
};

/**
 * The top of a meeting's page: where it is (organisation / team / meeting),
 * how long is left, and what can be done with it. Its icon tile and its top
 * edge are in the meeting's colour. On a phone it is one compact row: the
 * crumbs before the meeting's name are left out, and the page should pass
 * icon-only buttons as actions.
 */
export function MeetingBar({
  type,
  crumbs = [],
  title,
  status,
  actions,
}: {
  type: MeetingType;
  /** The places above the meeting, such as its organisation and team. */
  crumbs?: Crumb[];
  /** The meeting's name, or a control that renames it. */
  title: ReactNode;
  /** What the meeting is doing now, such as its timer (see StatusChip). */
  status?: ReactNode;
  /** Share, Present, and the meeting's "…" menu. */
  actions?: ReactNode;
}) {
  const { t } = useTranslation('shell');
  const slot = useContext(MeetingBarSlot);

  const bar = (
    <div
      data-slot="meeting-bar"
      data-meeting={type}
      className="flex h-full min-w-0 flex-1 items-center gap-3"
    >
      <MeetingTile type={type} size="md" />
      <nav aria-label={t('meetingBar.breadcrumb')} className="min-w-0 flex-1">
        <ol className="flex min-w-0 items-center gap-1.5 text-sm">
          {crumbs.map((crumb, index) => (
            <li
              // Crumbs have no id of their own; their place in the path is what they are.
              key={index}
              className="hidden min-w-0 shrink items-center gap-1.5 md:flex"
            >
              {crumb.to ? (
                <Link
                  to={crumb.to}
                  className="truncate rounded-sm text-fg-muted transition-colors duration-100 hover:text-fg"
                >
                  {crumb.label}
                </Link>
              ) : (
                <span className="truncate text-fg-muted">{crumb.label}</span>
              )}
              <span aria-hidden className="text-fg-muted">
                /
              </span>
            </li>
          ))}
          <li aria-current="page" className="flex min-w-0 flex-1 items-center font-semibold text-fg">
            <div className="min-w-0 truncate">{title}</div>
          </li>
        </ol>
      </nav>
      {status && <div className="flex shrink-0 items-center">{status}</div>}
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  );

  if (slot) return createPortal(bar, slot);
  return (
    <header
      data-meeting={type}
      className="sticky top-0 z-10 border-b border-hairline bg-ground"
    >
      <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-meeting" />
      <div className="flex h-12 items-center px-4">{bar}</div>
    </header>
  );
}

/**
 * A reading in the meeting bar, such as the time left: figures in Geist Mono
 * that do not shift as they change. `alert` marks it, for example when time is up.
 */
export function StatusChip({
  alert = false,
  className,
  children,
}: {
  alert?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'figures inline-flex h-8 items-center gap-2 rounded-md border px-2.5 text-sm font-medium',
        alert
          ? 'border-transparent bg-danger-soft text-danger-text'
          : 'border-hairline bg-panel text-fg',
        className,
      )}
    >
      {children}
    </span>
  );
}
