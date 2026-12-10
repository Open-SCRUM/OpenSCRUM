import {
  CalendarCheck,
  Gauge,
  HeartPulse,
  Layers,
  ListChecks,
  MessagesSquare,
  Presentation,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { MeetingType } from './meeting-types.ts';

const icons: Record<MeetingType, LucideIcon> = {
  planning: Layers,
  refinement: ListChecks,
  'sprint-review': Presentation,
  retrospective: MessagesSquare,
  'health-check': HeartPulse,
  standup: CalendarCheck,
  capacity: Gauge,
};

/**
 * A kind of meeting's mark: its icon, white on its own colour. Decorative, so
 * whatever it sits beside must name the meeting.
 */
export function MeetingTile({
  type,
  size = 'sm',
  className,
}: {
  type: MeetingType;
  /** `sm` is 20px, beside a line of text; `md` is 24px, in the meeting bar. */
  size?: 'sm' | 'md';
  className?: string;
}) {
  const Icon = icons[type];
  return (
    <span
      aria-hidden
      data-meeting={type}
      className={cn(
        'grid shrink-0 place-items-center rounded-sm bg-meeting text-on-fill',
        size === 'sm' ? 'size-5' : 'size-6 rounded-md',
        className,
      )}
    >
      <Icon className={size === 'sm' ? 'size-3' : 'size-3.5'} strokeWidth={2.25} />
    </span>
  );
}
