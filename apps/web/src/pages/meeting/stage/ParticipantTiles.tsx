import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { initials } from '../../../organisation.ts';

/** Someone on the stage: whether they have done what the meeting asks (voted, answered, written), and their marks, such as Guest. */
export type Participant = { userId: string; name: string; done: boolean; marks?: ReactNode };

/**
 * Who is here, and who has done what the meeting asks: initials on a phone,
 * and where there is room a tile each, in one row for up to eight people, so
 * that what is below stays on screen however many join. Someone who has done
 * it has a tick on their initials; someone still thinking has a dashed frame.
 * Your own tile is edged in the meeting's colour. A name too long for its
 * tile is cut short, and is there whole on hover and for screen readers.
 *
 * `className` places the row, such as centring it on a wide screen; `label`
 * names the list, and `doneLabel` and `pendingLabel` say each person's state
 * to a screen reader.
 */
export function ParticipantTiles({
  people,
  you,
  presenting,
  label,
  doneLabel,
  pendingLabel,
  className,
}: {
  people: Participant[];
  /** The viewer, whose tile is edged. */
  you?: string;
  presenting: boolean;
  label: string;
  doneLabel: string;
  pendingLabel: string;
  className?: string;
}) {
  // Whether anyone has marks, so that every tile keeps a row for them.
  const marked = people.some((person) => person.marks);
  return (
    <ul
      className={cn(
        'flex',
        presenting
          ? cn('gap-3', people.length > 8 && 'flex-wrap')
          : cn('flex-wrap gap-1.5 sm:gap-2', people.length <= 8 && 'sm:flex-nowrap'),
        className,
      )}
      aria-label={label}
    >
      {people.map((person) => (
        <li
          key={person.userId}
          title={person.name}
          className={cn(
            'flex items-center',
            presenting
              ? 'flex-col gap-3 rounded-xl border px-3 pt-5 pb-4 text-lg'
              : 'gap-1.5 text-sm sm:flex-col sm:gap-2 sm:rounded-lg sm:border sm:px-2 sm:pt-3 sm:pb-2.5',
            // Up to eight share the row; more wrap, in tiles of one size.
            people.length <= 8
              ? presenting
                ? 'min-w-0 max-w-44 flex-1 basis-0'
                : 'sm:min-w-0 sm:max-w-32 sm:flex-1 sm:basis-0'
              : presenting
                ? 'w-40'
                : 'sm:w-28',
            presenting
              ? person.done
                ? 'border-hairline bg-panel'
                : 'border-dashed border-fg-muted text-fg-muted'
              : person.done
                ? 'sm:border-hairline sm:bg-panel'
                : 'text-fg-muted sm:border-dashed sm:border-fg-muted',
            person.userId === you && !presenting && 'sm:border-meeting',
          )}
        >
          <span
            aria-hidden
            className={cn(
              'relative grid shrink-0 place-items-center rounded-full font-semibold',
              presenting ? 'size-14 text-lg' : 'size-8 text-xs sm:size-10 sm:text-sm',
              person.done
                ? 'bg-raised text-fg'
                : presenting
                  ? 'bg-raised'
                  : 'border border-dashed border-fg-muted sm:border-0 sm:bg-raised',
            )}
          >
            {initials(person.name)}
            {person.done && (
              <Check
                className={cn(
                  'absolute -right-0.5 -bottom-0.5 rounded-full bg-success p-0.5 text-on-fill',
                  presenting ? 'size-5' : 'size-3.5 sm:size-4',
                )}
              />
            )}
          </span>
          <span className={cn('truncate', presenting ? 'w-full text-center' : 'max-sm:sr-only sm:w-full sm:text-center')}>
            {person.name}
          </span>
          {marked && (
            <span className={cn('flex h-5 items-center justify-center gap-1', !presenting && 'max-sm:hidden')}>
              {person.marks}
            </span>
          )}
          <span className="sr-only">{person.done ? doneLabel : pendingLabel}</span>
        </li>
      ))}
    </ul>
  );
}
