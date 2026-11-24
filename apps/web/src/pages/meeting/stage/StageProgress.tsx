import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * The count in a progress line's words, such as the 4 of "4 of 6 voted":
 * semibold at full strength, in the words' own font with tabular figures, so
 * that the phrase is not set in two fonts.
 */
export const progressCount = <span className="font-semibold text-fg tabular-nums" />;

/**
 * How far the people here have got, such as "4 of 6 voted", beside a bar in
 * the meeting's colour that eases to its new width. `children` are the
 * words, said politely to a screen reader as they change; the bar is only a
 * picture of them. `className` places it, such as centring it on a wide screen.
 */
export function StageProgress({
  done,
  total,
  presenting,
  className,
  children,
}: {
  done: number;
  total: number;
  presenting: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('flex items-center', presenting ? 'gap-5' : 'gap-3 lg:gap-4', className)}>
      <p aria-live="polite" className={cn('shrink-0 text-fg-secondary', presenting ? 'text-3xl' : 'text-sm lg:text-xl')}>
        {children}
      </p>
      <span
        aria-hidden
        className={cn('flex-1 overflow-hidden rounded-full bg-raised', presenting ? 'h-3' : 'h-1.5 lg:h-2')}
      >
        <span
          className="block h-full rounded-full bg-meeting transition-[width] duration-300 ease-out"
          style={{ width: `${total ? (done / total) * 100 : 0}%` }}
        />
      </span>
    </div>
  );
}
