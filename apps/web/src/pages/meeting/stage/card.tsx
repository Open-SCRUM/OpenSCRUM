import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** The shape every card on a meeting's stage shares: a vote, an answer, the verdict's tile. */
export const cardShape = 'grid place-items-center rounded-lg border font-semibold';

/**
 * A card that turns over when a reveal plays (see playReveal): `children`,
 * its face, which must be `backface-hidden`, with a back in the meeting's
 * colour that faces the viewer while it turns. `className` sizes it. A card
 * that does not `turn`, such as a missing vote, has no back and stays still.
 * A `wide` card, such as a retrospective's, is seen from further away, so
 * that its near edge does not loom as it turns.
 */
export function TurningCard({
  turns = true,
  wide = false,
  className,
  children,
}: {
  turns?: boolean;
  wide?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={wide ? 'perspective-distant' : 'perspective-midrange'}>
      <div data-reveal={turns ? 'card' : undefined} className={cn('relative transform-3d', className)}>
        {children}
        {turns && (
          // Only a picture: a hidden back still takes clicks in Chrome, and it
          // lies over the face, so it lets them through to the face's controls.
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 rotate-y-180 rounded-lg border border-meeting bg-meeting backface-hidden"
          />
        )}
      </div>
    </div>
  );
}
