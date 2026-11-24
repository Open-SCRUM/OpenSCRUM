import { CircleStop, Pause, Play, Plus, Timer as TimerIcon, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  clockOffset,
  MAX_TIMER_MINUTES,
  TIMER_PRESET_MINUTES,
  timerRemaining,
  type TimerKind,
  type TimerState,
} from '@openscrum/shared';
import { StatusChip } from '@/components/MeetingBar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useLiveSocket } from '@/lib/live-socket';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '../../api.ts';
import { ErrorMessage } from '../../ui.tsx';
import { Popover, PopoverContent, PopoverTrigger } from './Popover.tsx';

const SOUND_KEY = 'openscrum.timer-sound';

/** How long a timer that has run out pulses before it settles. */
const PULSE_MS = 5000;

/** Whether this person wants the sound when a timer ends. On unless they turned it off. */
function soundWanted() {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** A short two-note chime made in the browser, so nothing is fetched. It fails quietly. */
function chime() {
  try {
    const context = new AudioContext();
    const start = context.currentTime;
    for (const [index, frequency] of [880, 660].entries()) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start + index * 0.25);
      gain.gain.exponentialRampToValueAtTime(0.2, start + index * 0.25 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + index * 0.25 + 0.4);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(start + index * 0.25);
      oscillator.stop(start + index * 0.25 + 0.4);
    }
    setTimeout(() => void context.close(), 1000);
  } catch {
    // No audio here, or the browser wants a click first. The visual cue is enough.
  }
}

const clock = (ms: number) => {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/**
 * The timer of a meeting, the same for everyone who has it open, as a chip
 * in the meeting bar. Anyone can see it, and open it to turn its sound on or
 * off; `canControl` says whether this person may also start, extend, pause
 * and stop it. Someone who may start one sees a timer button while none is
 * running; anyone else sees nothing until there is one. The countdown runs
 * from the server's clock, as far as this one is out, so people whose clocks
 * differ still see the same time.
 *
 * Nothing here ever changes the meeting when the time runs out. It shows a
 * cue, plays a short sound unless this person turned it off, and says so to
 * screen readers (at the start, with a minute left and at the end, not every
 * second).
 *
 * In the presenter view it is drawn `large`, in the meeting itself, so that
 * the room can read it on a shared screen; it opens the same panel.
 */
export function Timer({
  kind,
  id,
  canControl,
  size = 'chip',
}: {
  kind: TimerKind;
  id: string;
  canControl: boolean;
  size?: 'chip' | 'large';
}) {
  const { t } = useTranslation('meeting');
  const path = `/api/timers/${kind}/${id}`;
  const { state } = useLiveSocket<TimerState>(`/ws/timers/${kind}/${id}`, path);
  const [now, setNow] = useState(Date.now());
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const [error, setError] = useState<string>();
  const [announcement, setAnnouncement] = useState('');
  const [sound, setSound] = useState(soundWanted);

  // How far this clock is from the server's, as of the latest message.
  const offset = useMemo(() => (state ? clockOffset(state.now, Date.now()) : 0), [state]);
  const timer = state?.timer ?? null;
  const running = timer?.status === 'running';
  const remaining = timer ? timerRemaining(timer, offset, now) : 0;
  const ended = running && remaining === 0;

  // A timer that has run out pulses for a few seconds, to catch an eye, then
  // stays as a steady "Time's up" until someone clears it.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    if (!ended) return;
    const timeout = setTimeout(() => setSettled(true), PULSE_MS);
    return () => clearTimeout(timeout);
  }, [ended, timer?.endsAt]);

  // Redraw while it counts down, a few times a second so that it never lags a second behind.
  useEffect(() => {
    if (!running) return;
    const interval = setInterval(() => setNow(Date.now()), 250);
    setNow(Date.now());
    return () => clearInterval(interval);
  }, [running, timer?.endsAt]);

  // Announce and chime on what happens while the page is open. What was already
  // so when it was opened (a timer that ran out earlier) is not announced.
  const seen = useRef<{ present: boolean; remaining: number } | undefined>(undefined);
  const seconds = Math.ceil(remaining / 1000);
  useEffect(() => {
    if (state === undefined) return;
    const before = seen.current;
    seen.current = { present: timer !== null, remaining };
    if (!before || !timer) return;
    if (!before.present) setAnnouncement(
        t('timer.started', { count: Math.max(1, Math.round(remaining / 60_000)) }),
      );
    else if (running && before.remaining > 60_000 && remaining <= 60_000 && remaining > 0) {
      setAnnouncement(t('timer.oneMinuteLeft'));
    } else if (running && before.remaining > 0 && remaining === 0) {
      setAnnouncement(t('timer.timesUpAnnouncement'));
      if (soundWanted()) chime();
    }
    // `seconds` stands in for `remaining`, so that this runs once a second at most.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, seconds]);

  /** Sends a change. The panel stays open on a failure, to say what went wrong. */
  const send = async (method: 'POST' | 'DELETE', action: string, body?: object) => {
    const failure = await errorMessage(api(method, `${path}${action}`, body));
    setError(failure);
    if (!failure) setOpen(false);
  };

  const toggleSound = () => {
    const next = !sound;
    setSound(next);
    try {
      localStorage.setItem(SOUND_KEY, next ? 'on' : 'off');
    } catch {
      // Not remembered, but it still applies until the page is closed.
    }
  };

  const customMinutes = Number(custom);
  const customValid = Number.isInteger(customMinutes) && customMinutes >= 1 && customMinutes <= MAX_TIMER_MINUTES;

  const status = (
    <p role="status" className="sr-only">
      {announcement}
    </p>
  );
  if (!timer && !canControl) return status;

  return (
    <>
      {status}
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setError(undefined);
        }}
      >
        <PopoverTrigger asChild>
          {timer ? (
            <button
              type="button"
              className={cn(
                'group/timer outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                size === 'large' ? 'rounded-lg' : 'rounded-md',
              )}
            >
              <StatusChip
                alert={ended}
                className={cn(
                  'transition-colors duration-100',
                  size === 'large' ? 'h-auto gap-3 rounded-lg px-4 py-1.5 text-4xl font-semibold' : 'pointer-coarse:h-10',
                  !ended && 'group-hover/timer:bg-raised group-aria-expanded/timer:bg-raised',
                  ended && !settled && 'motion-safe:animate-pulse',
                )}
              >
                {timer.status === 'paused' ? (
                  <Pause aria-hidden className={cn('text-fg-muted', size === 'large' ? 'size-6' : 'size-3.5')} />
                ) : (
                  <span
                    aria-hidden
                    className={cn('rounded-full', size === 'large' ? 'size-3' : 'size-2', ended ? 'bg-danger' : 'bg-meeting')}
                  />
                )}
                <span className="sr-only">{t('timer.title')} </span>
                {/* A timer role is not announced as it changes, so the countdown stays quiet. */}
                <span role="timer">
                  {ended ? <span className="font-sans">{t('timer.timesUp')}</span> : clock(remaining)}
                  {timer.status === 'paused' && <span className="sr-only"> {t('timer.paused')}</span>}
                </span>
              </StatusChip>
            </button>
          ) : size === 'large' ? (
            <Button variant="outline" size="lg">
              <TimerIcon />
              {t('timer.title')}
            </Button>
          ) : (
            <Button variant="ghost" size="icon" aria-label={t('timer.title')} title={t('timer.title')}>
              <TimerIcon />
            </Button>
          )}
        </PopoverTrigger>
        <PopoverContent aria-label={t('timer.title')} className="w-80 space-y-3">
          {timer ? (
            <>
              <p className="flex items-baseline justify-between gap-3">
                <span className="font-medium">{t('timer.title')}</span>
                {/* Words are in the UI sans; only the countdown is figures. */}
                {ended || timer.status === 'paused' ? (
                  <span className="text-fg-secondary">{ended ? t('timer.timesUp') : t('timer.paused')}</span>
                ) : (
                  <span className="figures text-fg-secondary">{clock(remaining)}</span>
                )}
              </p>
              {canControl && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => send('POST', '/add-minute')}>
                    <Plus />
                    {t('timer.addMinute')}
                  </Button>
                  {timer.status === 'paused' ? (
                    <Button variant="outline" size="sm" onClick={() => send('POST', '/resume')}>
                      <Play />
                      {t('timer.resume')}
                    </Button>
                  ) : (
                    !ended && (
                      <Button variant="outline" size="sm" onClick={() => send('POST', '/pause')}>
                        <Pause />
                        {t('timer.pause')}
                      </Button>
                    )
                  )}
                  <Button variant="outline" size="sm" onClick={() => send('DELETE', '')}>
                    <CircleStop />
                    {t('timer.stop')}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="font-medium">{t('timer.startTitle')}</p>
              <div className="grid grid-cols-5 gap-1.5">
                {TIMER_PRESET_MINUTES.map((minutes) => (
                  <Button
                    key={minutes}
                    variant="outline"
                    size="sm"
                    className="px-0"
                    onClick={() => send('POST', '', { minutes })}
                  >
                    {t('timer.preset', { minutes })}
                  </Button>
                ))}
              </div>
              <form
                className="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (customValid) void send('POST', '', { minutes: customMinutes });
                }}
              >
                <Input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MAX_TIMER_MINUTES}
                  value={custom}
                  onChange={(event) => setCustom(event.target.value)}
                  aria-label={t('timer.minutes')}
                  placeholder={t('timer.minutes')}
                  className="w-24"
                />
                <Button type="submit" size="sm" disabled={!customValid}>
                  {t('timer.start')}
                </Button>
              </form>
            </>
          )}
          <ErrorMessage>{error}</ErrorMessage>
          <Button
            variant="ghost"
            size="sm"
            className="-ml-1"
            aria-pressed={sound}
            onClick={toggleSound}
          >
            {sound ? <Volume2 /> : <VolumeX />}
            {t('timer.sound')}
          </Button>
        </PopoverContent>
      </Popover>
    </>
  );
}
