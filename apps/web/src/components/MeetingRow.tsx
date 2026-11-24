import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useFormat } from '../i18n';
import type { MeetingType } from './meeting-types.ts';
import { MeetingTile } from './MeetingTile.tsx';

/** A list of meetings: one panel, its rows divided by hairlines. */
export function MeetingList({ children }: { children: ReactNode }) {
  return <ul className="divide-y overflow-hidden rounded-lg border bg-card">{children}</ul>;
}

/**
 * The day a meeting started or was archived, the same short way in every
 * list: "24 Nov", with the year only when it is not this one.
 */
function ShortDate({ at, archived }: { at: string; archived: boolean }) {
  const { t } = useTranslation('meeting');
  const format = useFormat();
  const date = new Date(at);
  const full = format.date(date, { dateStyle: 'long' });
  return (
    <time
      dateTime={at}
      title={archived ? t('row.archived', { date: full }) : t('row.started', { date: full })}
      className="shrink-0 text-xs text-fg-muted tabular-nums sm:w-20 sm:text-right"
    >
      {format.date(date, {
        day: 'numeric',
        month: 'short',
        year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
      })}
    </time>
  );
}

/**
 * One meeting in a list, the same in every list: its name, any status or
 * phase badges, a short date and its team in quiet text, then the row's menu.
 * One dense line from `sm`; on a phone the name has a line of its own, so it
 * is never cut short, with the rest under it.
 *
 * The whole row is lit on hover and opens the meeting: the link's area covers
 * it, and `action` sits above that, so the menu (or a Restore button) still
 * works.
 */
export function MeetingRow({
  to,
  name,
  kind,
  badges,
  meta,
  date,
  team,
  action,
}: {
  to: string;
  name: string;
  /** The kind of meeting, as its tile and its name, for a list of more than one kind. */
  kind?: { type: MeetingType; label: string };
  /** Status or phase badges, beside the name. */
  badges?: ReactNode;
  /** More to say before the date, such as who is in a meeting that is live. */
  meta?: ReactNode;
  /** When the meeting started, or was archived. */
  date?: { at: string; archived?: boolean };
  /** The team, or "Organisation"; left out where the organisation has no teams. */
  team?: string;
  /** The row's menu, or another action for it. */
  action?: ReactNode;
}) {
  return (
    <li className="group relative flex items-center hover:bg-accent">
      <Link
        to={to}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 py-2.5 pr-4 pl-4 outline-none after:absolute after:inset-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset group-has-data-[slot=row-action]:pr-2 sm:py-0"
      >
        {kind && <MeetingTile type={kind.type} className="max-sm:mt-px max-sm:self-start" />}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 sm:h-11 sm:flex-nowrap">
          <span
            title={name}
            className="w-full min-w-0 text-sm font-medium wrap-anywhere sm:w-auto sm:truncate"
          >
            {kind && <span className="sr-only">{`${kind.label}: `}</span>}
            {name}
          </span>
          {badges && <span className="flex shrink-0 items-center gap-1.5 empty:hidden">{badges}</span>}
          <span className="flex min-w-0 items-center gap-3 sm:ml-auto">
            {meta}
            {date && <ShortDate at={date.at} archived={date.archived ?? false} />}
            {team !== undefined && (
              <span title={team} className="min-w-0 truncate text-xs text-fg-muted sm:w-24 sm:shrink-0">
                {team}
              </span>
            )}
          </span>
        </span>
      </Link>
      {action && (
        <div data-slot="row-action" className="relative z-10 mr-2 flex shrink-0 items-center">
          {action}
        </div>
      )}
    </li>
  );
}
