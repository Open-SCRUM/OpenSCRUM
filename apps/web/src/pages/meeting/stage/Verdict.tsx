import { Check } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { cn } from '@/lib/utils';
import { cardShape } from './card.tsx';

/**
 * What a reveal comes to, leading the stage once it lands: a large tile
 * beside a heading, with whatever is done about it right under it, as
 * `children`. The tile is filled in the meeting's colour for an answer
 * (`answer`); for a `split`, something to talk about rather than an answer,
 * it is only outlined, dashed; with nothing to show (`none`) it is empty and
 * shows a dash. `agreed` puts a tick before the heading. `detail` is a second,
 * quieter line under it.
 *
 * Its heading is what focus moves to after a live reveal (see useReveal), so
 * it says the whole verdict, `detail` included. It settles into place as the
 * reveal plays (`data-reveal="verdict"`). `className` places the tile and
 * heading, such as centring them on a wide screen.
 */
export function Verdict({
  face,
  tone,
  agreed = false,
  heading,
  detail,
  headingRef,
  presenting,
  className,
  children,
}: {
  /** What the tile shows: a card's face, an icon. */
  face?: ReactNode;
  tone: 'answer' | 'split' | 'none';
  agreed?: boolean;
  heading: ReactNode;
  detail?: ReactNode;
  headingRef: Ref<HTMLHeadingElement>;
  presenting: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div data-reveal="verdict" className="space-y-5">
      <div className={cn('flex items-center gap-4 sm:gap-6', className)}>
        <div
          aria-hidden
          className={cn(
            cardShape,
            'figures shrink-0',
            presenting ? 'h-40 w-28 rounded-xl text-6xl' : 'h-20 w-14 text-3xl sm:h-24 sm:w-[4.25rem] sm:text-4xl',
            tone === 'none'
              ? 'border-dashed border-fg-muted text-fg-muted'
              : tone === 'split'
                ? 'border-2 border-dashed border-meeting bg-meeting-soft text-meeting-text'
                : 'border-meeting bg-meeting text-on-fill',
          )}
        >
          {tone === 'none' ? '–' : face}
        </div>
        <h3 ref={headingRef} id="verdict" tabIndex={-1} className="min-w-0 outline-none">
          <span
            className={cn(
              'flex items-center gap-2 font-semibold text-fg',
              presenting ? 'text-6xl leading-tight' : 'text-2xl sm:text-3xl',
            )}
          >
            {agreed && (
              <Check aria-hidden className={cn('shrink-0 text-success-text', presenting ? 'size-12' : 'size-7')} />
            )}
            {heading}
          </span>
          {detail && (
            <span className={cn('mt-1 block font-normal text-fg-secondary', presenting ? 'text-2xl' : 'text-base')}>
              {detail}
            </span>
          )}
        </h3>
      </div>
      {children}
    </div>
  );
}
