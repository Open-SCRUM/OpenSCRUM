import { MAX_REPEAT_WEEKS, type RecurringKind, type RecurringSeries, type SeriesCurrent } from '@openscrum/shared';
import { CalendarClock, CalendarPlus, Download, Pause, Play, Square } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { api, errorMessage } from '../api.ts';
import { useFormat } from '../i18n/index.ts';
import { MeetingLoading } from '../pages/meeting/MeetingHeader.tsx';
import { Button, ConfirmButton, ErrorMessage, Form } from '../ui.tsx';

// Scheduling the next retrospective or health check, and the series that
// makes them: when the next one is, its calendar invite, and pausing or
// stopping it. Times are the reader's own, from their browser; the series
// keeps the time zone it was scheduled in for the dates after the first.

const pathOf: Record<RecurringKind, string> = {
  retrospective: '/retrospectives',
  'health-check': '/health-checks',
};

/** The browser's time zone, such as Europe/London. */
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A date input's value, two weeks from today. */
function inTwoWeeks() {
  const date = new Date(Date.now() + 14 * 24 * 3_600_000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/** A series' next date, how it repeats, its calendar invite, and for those who may, pause and stop. */
function SeriesCard({ series, onChange }: { series: RecurringSeries; onChange: () => void }) {
  const { t } = useTranslation('meeting');
  const format = useFormat();
  const [error, setError] = useState<string>();
  const when = (iso: string) => format.dateTime(iso, { dateStyle: 'full', timeStyle: 'short' });
  const call = async (request: Promise<unknown>) => {
    setError(await errorMessage(request));
    onChange();
  };

  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-0.5">
          <p className="font-medium wrap-anywhere">{series.name}</p>
          <p className="text-sm text-fg-secondary">
            {series.nextAt ? t('schedule.next', { date: when(series.nextAt) }) : t('schedule.done')}
          </p>
          <p className="text-sm text-muted-foreground">
            {series.paused
              ? t('schedule.paused')
              : series.repeatWeeks
                ? t('schedule.repeats', { count: series.repeatWeeks })
                : t('schedule.once')}
          </p>
        </div>
        {series.canChange && series.nextAt && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => call(api('POST', `/api/recurring/${series.id}/pause`, { paused: !series.paused }))}
            >
              {series.paused ? <Play /> : <Pause />}
              {series.paused ? t('schedule.resume') : t('schedule.pause')}
            </Button>
            <ConfirmButton
              title={t('schedule.stopTitle', { name: series.name })}
              description={t('schedule.stopWarning')}
              confirmLabel={t('schedule.stop')}
              tone="destructive"
              onConfirm={() => call(api('DELETE', `/api/recurring/${series.id}`))}
            >
              <Square />
              {t('schedule.stop')}
            </ConfirmButton>
          </div>
        )}
      </div>
      {series.nextAt && (
        <div className="space-y-1">
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <a href={series.calendar.ics} download>
                <Download />
                {t('schedule.ics')}
              </a>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <a href={series.calendar.google} target="_blank" rel="noreferrer">
                <CalendarPlus />
                {t('schedule.google')}
              </a>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <a href={series.calendar.outlook} target="_blank" rel="noreferrer">
                <CalendarPlus />
                {t('schedule.outlook')}
              </a>
            </Button>
          </div>
          {series.repeatWeeks && <p className="text-xs text-muted-foreground">{t('schedule.outlookFirst')}</p>}
        </div>
      )}
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );
}

/** The form that schedules the next meeting like this one. */
function ScheduleForm({
  kind,
  meetingId,
  meetingName,
  onScheduled,
}: {
  kind: RecurringKind;
  meetingId: string;
  meetingName: string;
  onScheduled: () => void;
}) {
  const { t } = useTranslation('meeting');
  const id = useId();
  return (
    <Form
      className="grid max-w-3xl gap-3 sm:grid-cols-2 sm:items-end"
      submitLabel={t('schedule.submit')}
      action={async (values) => {
        const startsAt = new Date(`${values.date}T${values.time}`);
        if (Number.isNaN(startsAt.getTime()) || startsAt.getTime() <= Date.now()) return t('schedule.future');
        const failed = await errorMessage(
          api('POST', '/api/recurring', {
            kind,
            meetingId,
            name: values.name,
            startsAt: startsAt.toISOString(),
            timeZone: browserTimeZone(),
            repeatWeeks: values.repeat ? Number(values.repeat) : null,
          }),
        );
        if (!failed) onScheduled();
        return failed;
      }}
    >
      <div className="space-y-2 sm:col-span-2">
        <Label htmlFor={`${id}-name`}>{t('schedule.name')}</Label>
        <Input id={`${id}-name`} name="name" required maxLength={100} defaultValue={meetingName} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-date`}>{t('schedule.date')}</Label>
        <Input id={`${id}-date`} name="date" type="date" required defaultValue={inTwoWeeks()} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-time`}>{t('schedule.time')}</Label>
        <Input id={`${id}-time`} name="time" type="time" required defaultValue="10:00" />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-repeat`}>{t('schedule.repeat')}</Label>
        <NativeSelect id={`${id}-repeat`} name="repeat" className="w-full" defaultValue="">
          <option value="">{t('schedule.once')}</option>
          {Array.from({ length: MAX_REPEAT_WEEKS }, (_, index) => (
            <option key={index} value={index + 1}>
              {t('schedule.every', { count: index + 1 })}
            </option>
          ))}
        </NativeSelect>
      </div>
    </Form>
  );
}

/**
 * At the end of a retrospective or health check: "Schedule the next one", or
 * once it is scheduled, the series it belongs to. `seriesId` comes with the
 * meeting's state, which changes for everyone when someone schedules it.
 */
export function ScheduleNext({
  kind,
  meetingId,
  meetingName,
  seriesId,
}: {
  kind: RecurringKind;
  meetingId: string;
  meetingName: string;
  seriesId: string | null;
}) {
  const { t } = useTranslation('meeting');
  // undefined while loading, null when it is gone.
  const [series, setSeries] = useState<RecurringSeries | null>();
  const [open, setOpen] = useState(false);

  const load = useCallback(() => {
    if (!seriesId) return setSeries(null);
    api<RecurringSeries>('GET', `/api/recurring/${seriesId}`).then(setSeries, () => setSeries(null));
  }, [seriesId]);
  useEffect(load, [load]);

  return (
    <section aria-labelledby={`schedule-${meetingId}`} className="space-y-3">
      <div>
        <h2 id={`schedule-${meetingId}`} className="font-semibold">
          {seriesId ? t('schedule.heading') : t('schedule.title')}
        </h2>
        {!seriesId && <p className="text-sm text-muted-foreground">{t('schedule.hint')}</p>}
      </div>
      {seriesId && series && <SeriesCard series={series} onChange={load} />}
      {!seriesId &&
        (open ? (
          <ScheduleForm kind={kind} meetingId={meetingId} meetingName={meetingName} onScheduled={() => setOpen(false)} />
        ) : (
          <Button variant="outline" onClick={() => setOpen(true)}>
            <CalendarClock />
            {t('schedule.title')}
          </Button>
        ))}
    </section>
  );
}

/** The scheduled meetings of one kind still to come, for the list of meetings. `query` is its team filter. */
export function ScheduledList({ kind, query }: { kind: RecurringKind; query: string }) {
  const { t } = useTranslation('meeting');
  const [series, setSeries] = useState<RecurringSeries[]>([]);
  const load = useCallback(() => {
    api<RecurringSeries[]>('GET', `/api/recurring?kind=${kind}&${query}`).then(setSeries, () => setSeries([]));
  }, [kind, query]);
  useEffect(load, [load]);

  if (series.length === 0) return null;
  return (
    <section aria-labelledby={`scheduled-${kind}`} className="space-y-3">
      <h2 id={`scheduled-${kind}`} className="font-semibold">
        {t('schedule.heading')}
      </h2>
      <div className="grid gap-3 md:grid-cols-2">
        {series.map((entry) => (
          <SeriesCard key={entry.id} series={entry} onChange={load} />
        ))}
      </div>
    </section>
  );
}

/**
 * What a series' link opens, the one in its calendar invite: its latest
 * meeting, or until the first is created, when it will be.
 */
export function ScheduledMeeting() {
  const { t } = useTranslation('meeting');
  const format = useFormat();
  const { id } = useParams();
  // undefined while loading, null when it is gone.
  const [current, setCurrent] = useState<SeriesCurrent | null>();
  useEffect(() => {
    api<SeriesCurrent>('GET', `/api/recurring/${id}/current`).then(setCurrent, () => setCurrent(null));
  }, [id]);

  if (current === undefined) return <MeetingLoading />;
  if (current?.meetingId) return <Navigate replace to={`${pathOf[current.kind]}/${current.meetingId}`} />;
  return (
    <p className="mx-auto max-w-md py-16 text-center text-muted-foreground">
      {current?.nextAt
        ? t('schedule.notYet', { date: format.dateTime(current.nextAt, { dateStyle: 'full', timeStyle: 'short' }) })
        : t('schedule.gone')}
    </p>
  );
}
