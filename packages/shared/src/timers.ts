import { z } from 'zod';

/** The kinds of meeting that can have a timer. */
export const TIMER_KINDS = ['planning', 'retrospective', 'refinement', 'standup', 'sprint-review'] as const;
export type TimerKind = (typeof TIMER_KINDS)[number];

/** The longest a timer can be set for, and the longest it can be extended to. */
export const MAX_TIMER_MINUTES = 60;
/** The quick choices offered when starting a timer. */
export const TIMER_PRESET_MINUTES = [1, 2, 3, 5, 10] as const;

export const startTimerSchema = z.object({
  minutes: z.number().int().min(1).max(MAX_TIMER_MINUTES),
});

/** A meeting's timer: counting down, or paused with some time left. */
export type MeetingTimer = {
  status: 'running' | 'paused';
  /** When a running timer ends, in milliseconds since 1970 on the server's clock. */
  endsAt: number | null;
  /** What a paused timer has left, in milliseconds. */
  remainingMs: number | null;
  /** Who started it, if they are still around. */
  startedBy: string | null;
};

/**
 * What everyone with the meeting open is told. `timer` is null when there is
 * none. `now` is the server's clock when this was sent, which clients use to
 * work out how far theirs is out.
 */
export type TimerState = { timer: MeetingTimer | null; now: number };

/** How far the server's clock is ahead of this one (negative if behind). */
export const clockOffset = (serverNow: number, clientNow: number) => serverNow - clientNow;

/**
 * How many milliseconds the timer has left, counting down from the server's
 * clock as estimated through `offset`, never from this clock alone. It does
 * not go below zero.
 */
export function timerRemaining(timer: MeetingTimer, offset: number, clientNow: number) {
  if (timer.status === 'paused') return Math.max(0, timer.remainingMs ?? 0);
  return Math.max(0, (timer.endsAt ?? 0) - (clientNow + offset));
}
