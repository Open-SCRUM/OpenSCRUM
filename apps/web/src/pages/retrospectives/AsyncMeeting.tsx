import { ASYNC_DEFAULT_HOURS, type AsyncMeetingState } from '@openscrum/shared';
import { Clock } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useFormat, useLocale } from '../../i18n/index.ts';
import { ConfirmButton } from '../../ui.tsx';

// What planning poker and retrospectives share for async meetings: choosing
// the end time when starting one, showing it, and showing how far people are.
// The server keeps the end time as an instant; every time shown here is the
// reader's own, from their browser.

/** The value of a `datetime-local` input for `date`, which is in the browser's own time zone. */
const localValue = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

const inAWhile = () => new Date(Date.now() + ASYNC_DEFAULT_HOURS * 3_600_000);

/** A time in the reader's own time zone, such as "Tue 24 Nov, 10:00". */
function useLocalTime() {
  const format = useFormat();
  return (iso: string) =>
    format.dateTime(iso, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    });
}

/** How long until a time, in words: "in 5 hours", "in 20 minutes". */
function useUntilThen() {
  const { t } = useTranslation('retrospectives');
  const { locale } = useLocale();
  return (iso: string, now: number) => {
    const minutes = Math.round((new Date(iso).getTime() - now) / 60_000);
    const words = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    if (minutes < 1) return t('async.now');
    if (minutes < 60) return words.format(minutes, 'minute');
    if (minutes < 48 * 60) return words.format(Math.round(minutes / 60), 'hour');
    return words.format(Math.round(minutes / (24 * 60)), 'day');
  };
}

/** The current time, brought up to date every half minute while something on the page counts down. */
function useNow() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * The fields for starting a meeting as async, and what to send with the
 * request: nothing for a live meeting. The end time starts 24 hours ahead and
 * is chosen in the starter's own time.
 */
export function useAsyncStart(label?: string) {
  const { t } = useTranslation('retrospectives');
  const id = useId();
  const [on, setOn] = useState(false);
  const [endsAt, setEndsAt] = useState(() => localValue(inAWhile()));
  const end = new Date(endsAt);
  const valid = !on || (!Number.isNaN(end.getTime()) && end.getTime() > Date.now());

  const fields: ReactNode = (
    <div className="space-y-2 pt-1">
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${id}-async`}
          checked={on}
          onCheckedChange={(checked) => {
            setOn(checked === true);
            // Every time it is switched on, it starts 24 hours from then.
            if (checked === true) setEndsAt(localValue(inAWhile()));
          }}
        />
        <Label htmlFor={`${id}-async`} className="text-sm font-normal text-muted-foreground">
          {label ?? t('async.start')}
        </Label>
      </div>
      {on && (
        <div className="space-y-1">
          <Label htmlFor={`${id}-ends`} className="text-sm font-normal text-muted-foreground">
            {t('async.ends')}
          </Label>
          <Input
            id={`${id}-ends`}
            type="datetime-local"
            className="w-full sm:w-64"
            value={endsAt}
            min={localValue(new Date())}
            required
            onChange={(event) => setEndsAt(event.target.value)}
          />
          {!valid && (
            <p role="alert" className="text-sm text-destructive">
              {t('async.future')}
            </p>
          )}
        </div>
      )}
    </div>
  );

  return {
    fields,
    /** Added to the request that starts the meeting. */
    body: on && valid ? { async: { endsAt: end.toISOString() } } : {},
    /** Whether what was chosen can be sent. */
    valid,
  };
}

/** A short badge for a list of meetings: "Async · ends Tue 24 Nov, 10:00", only while it is waiting. */
export function AsyncBadge({
  endsAt,
  revealedAt,
  className,
}: {
  endsAt: string | null | undefined;
  revealedAt: string | null | undefined;
  className?: string;
}) {
  const { t } = useTranslation('retrospectives');
  const localTime = useLocalTime();
  if (!endsAt || revealedAt) return null;
  return (
    <Badge variant="secondary" className={className}>
      <Clock aria-hidden />
      {t('async.badge', { time: localTime(endsAt) })}
    </Badge>
  );
}

/**
 * What an async meeting shows above everything else: when it ends in the
 * reader's own time, how far they have got, and for those who run it how far
 * everyone has. `progress` says what a person's count is of, such as "voted".
 */
export function AsyncBanner({
  meeting,
  progress,
  onSwitch,
  switchDescription,
  switchLabel,
  switchTitle,
  children,
}: {
  meeting: AsyncMeetingState;
  /** A person's progress in words, such as "7 of 12 voted". */
  progress: (person: { done: number; total: number | null; finished: boolean }) => string;
  /** Switches the meeting to live now. Only offered to those who may. */
  onSwitch: () => void;
  /** What switching to live does, for the confirmation. */
  switchDescription: string;
  /** Optional custom button label (defaults to "Reveal now"). */
  switchLabel?: string;
  /** Optional custom dialog title (defaults to "Reveal now?"). */
  switchTitle?: string;
  /** More for the one who has not finished, such as a button to say so. */
  children?: ReactNode;
}) {
  const { t } = useTranslation('retrospectives');
  const localTime = useLocalTime();
  const untilThen = useUntilThen();
  const now = useNow();
  if (!meeting.open) {
    return meeting.revealedAt ? (
      <p className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground">
        <Clock aria-hidden className="size-4 shrink-0" />
        {t('async.endedLive', { time: localTime(meeting.revealedAt) })}
      </p>
    ) : null;
  }
  const ended = new Date(meeting.endsAt).getTime() <= now;

  return (
    <section
      aria-label={t('async.label')}
      className="mt-4 space-y-3 rounded-xl border border-primary/30 bg-brand-soft p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="flex min-w-0 items-start gap-2 font-medium">
          <Clock aria-hidden className="mt-1 size-4 shrink-0 text-brand-text" />
          <span>
            {ended ? (
              t('async.ending')
            ) : (
              <Trans
                t={t}
                i18nKey="async.endsAt"
                values={{ time: localTime(meeting.endsAt), until: untilThen(meeting.endsAt, now) }}
                components={{ muted: <span className="font-normal text-muted-foreground" /> }}
              />
            )}
          </span>
        </p>
        {meeting.canSwitchToLive && (
          <ConfirmButton
            variant="outline"
            title={switchTitle ?? t('async.revealTitle')}
            description={switchDescription}
            confirmLabel={switchLabel ?? t('async.reveal')}
            onConfirm={onSwitch}
          >
            {switchLabel ?? t('async.reveal')}
          </ConfirmButton>
        )}
      </div>
      {meeting.mine && (
        <p className="text-sm" aria-live="polite">
          {progress(meeting.mine)}
        </p>
      )}
      {children}
      {meeting.people && meeting.people.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer py-1 font-medium pointer-coarse:min-h-10">
            {t('async.finishedCount', {
              done: meeting.people.filter((person) => person.finished).length,
              total: meeting.people.length,
            })}
          </summary>
          <ul className="mt-2 divide-y rounded-lg border bg-card">
            {meeting.people.map((person) => (
              <li key={person.userId} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 truncate">{person.name}</span>
                <span className="flex shrink-0 items-center gap-2 text-muted-foreground">
                  {progress(person)}
                  {person.finished && <Badge variant="secondary">{t('async.finished')}</Badge>}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
