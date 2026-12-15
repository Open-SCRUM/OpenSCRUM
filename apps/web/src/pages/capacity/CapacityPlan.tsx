import {
  calculateCapacity,
  sprintFit,
  trackerNames,
  type CapacityState,
  type CapacitySummary,
  type CapacityTrackerData,
} from '@openscrum/shared';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { useLiveSocket } from '@/lib/live-socket';
import { api } from '../../api.ts';
import { SummaryExport } from '../../components/SummaryExport.tsx';
import { Button, ErrorMessage, PageHeader, Section, Sections } from '../../ui.tsx';
import { ConfidenceVotePanel, StartConfidenceVoteCard } from '../confidence/ConfidenceVotePanel.tsx';
import { AddStories } from './AddStories.tsx';
import { Availability } from './Availability.tsx';
import { useCapacityFormat } from './format.ts';
import { Velocity, velocityOf, type TrackerRead } from './Velocity.tsx';

/**
 * One plan, live: everyone who has it open sees each other's changes as they
 * are made. The tracker's side of it (velocity, and what is in the sprint) is
 * read when it is opened and when asked for again.
 */
export function CapacityPlan({ id }: { id: string }) {
  const { t } = useTranslation('capacity');
  const { num, points, showDate } = useCapacityFormat();
  const { state, connected } = useLiveSocket<CapacityState>(`/ws/capacity/${id}`, `/api/capacity/plans/${id}`);
  const [read, setRead] = useState<TrackerRead>();
  const [summary, setSummary] = useState<CapacitySummary>();
  const [error, setError] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  const [startingConfidence, setStartingConfidence] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      setRead(await api<CapacityTrackerData>('GET', `/api/capacity/plans/${id}/tracker`));
    } catch (failure) {
      setRead({ error: (failure as Error).message });
    } finally {
      setRefreshing(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const summaryVersion = state
    ? JSON.stringify([
        state.startDate,
        state.endDate,
        state.people,
        state.manualVelocity,
        state.velocityOverrides,
        state.added.length,
        state.confidenceVote,
      ])
    : '';
  useEffect(() => {
    if (!state) return;
    api<CapacitySummary>('GET', `/api/capacity/plans/${id}/summary`).then(setSummary, () => undefined);
  }, [id, summaryVersion, state]);

  if (state === undefined) return null;
  if (state === null) {
    return (
      <>
        <PageHeader title={t('plan.notFoundTitle')} description={t('plan.notFoundDescription')} />
        <Link to="/capacity" className="text-sm underline underline-offset-2">
          {t('plan.back')}
        </Link>
      </>
    );
  }

  /** Says what went wrong, or clears the message. */
  const attempt = async (request: Promise<unknown>) => {
    try {
      await request;
      setError(undefined);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  const saveSettings = (patch: Partial<Pick<CapacityState, 'startDate' | 'endDate' | 'velocityOverrides' | 'manualVelocity'>>) =>
    attempt(
      api('PUT', `/api/capacity/plans/${id}/settings`, {
        startDate: state.startDate,
        endDate: state.endDate,
        velocityOverrides: state.velocityOverrides,
        manualVelocity: state.manualVelocity,
        ...patch,
      }),
    );

  const velocity = velocityOf(state, read);
  const result =
    state.workingDays === null
      ? undefined
      : calculateCapacity({
          workingDays: state.workingDays,
          people: state.people.map(({ daysAway, percent }) => ({ daysAway, percent })),
          velocity,
        });
  const inSprint = read && 'closed' in read ? read.inSprint : null;
  const fit = result && inSprint ? sprintFit(result.points, inSprint.points) : undefined;

  const when =
    state.startDate && state.endDate
      ? t('plan.when', {
          count: state.workingDays ?? 0,
          start: showDate(state.startDate),
          end: showDate(state.endDate),
        })
      : t('plan.noDates');
  /** The working behind the capacity, in words. */
  const explanation = (capacity: NonNullable<typeof result>) => {
    if (state.people.length === 0) return t('result.nobody');
    if (state.workingDays === 0) return t('result.noWorkingDays');
    const figures = {
      available: num(capacity.availableDays),
      full: num(capacity.fullDays),
      percent: num(capacity.percent ?? 0),
    };
    if (capacity.velocity === null || capacity.points === null) return t('result.noVelocity', figures);
    return t('result.working', {
      ...figures,
      velocity: points(capacity.velocity),
      capacity: points(capacity.points),
    });
  };
  /** How the points in the sprint compare with the capacity, in words. */
  const fitText = (comparison: NonNullable<typeof fit>, inSprintPoints: number) => {
    const capacity = num(result?.points ?? 0);
    switch (comparison.state) {
      case 'over':
        return t('inSprint.over', { over: points(comparison.difference), inSprint: num(inSprintPoints), capacity });
      case 'full':
        return t('inSprint.full', { points: points(inSprintPoints), capacity });
      case 'room':
        return t('inSprint.room', { room: points(comparison.difference), inSprint: num(inSprintPoints), capacity });
      default:
        return t('inSprint.unknown', { points: points(inSprintPoints) });
    }
  };

  return (
    <>
      <PageHeader title={state.name} description={t('plan.header', { team: state.teamName ?? t('team.wholeOrganisation'), when })}>
        <div className="flex flex-wrap items-center gap-3">
          {!connected && <Badge variant="outline">{t('plan.reconnecting')}</Badge>}
          {summary && (
            <SummaryExport
              base={`/api/capacity/plans/${id}`}
              text={summary.text}
              markdown={`/api/capacity/plans/${id}/summary.md`}
            />
          )}
          <Link
            to={`/capacity?team=${state.teamId ?? 'organisation'}`}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground underline-offset-2 hover:underline"
          >
            <ArrowLeft className="size-4" />
            {t('plan.chooseAnother')}
          </Link>
        </div>
      </PageHeader>

      <ErrorMessage>{error}</ErrorMessage>

      <Sections>
        {state.workingDays === null && state.canEditSettings && (
          <Section
            title={t('dates.title')}
            description={t(state.provider === 'jira' ? 'dates.descriptionJira' : 'dates.descriptionTracker')}
          >
            <DatesForm onSave={(startDate, endDate) => saveSettings({ startDate, endDate })} />
          </Section>
        )}

        <Section
          title={t('availability.title')}
          description={t('availability.description')}
        >
          <Availability
            people={state.people}
            workingDays={state.workingDays}
            onChange={(userId, daysAway, percent) =>
              attempt(api('PUT', `/api/capacity/plans/${id}/people/${userId}`, { daysAway, percent }))
            }
          />
        </Section>

        <Section
          title={t('velocity.title')}
          description={t('velocity.description')}
        >
          <Velocity
            state={state}
            read={read}
            onRetry={load}
            onSave={(settings) => saveSettings(settings)}
          />
        </Section>

        <Section title={t('result.title')} description={t('result.description')}>
          <div className="space-y-4">
            {result ? (
              <div className="space-y-2 rounded-lg border bg-card px-4 py-4">
                <p className="text-3xl font-semibold tracking-tight">
                  {result.points === null ? '–' : num(result.points)}
                  {result.points !== null && (
                    <span className="ml-2 text-base font-normal text-muted-foreground">
                      {t('pointUnit', { count: result.points })}
                    </span>
                  )}
                </p>
                <p role="status" className="text-pretty">
                  {explanation(result)}
                </p>
              </div>
            ) : (
              <p className="rounded-lg border border-dashed px-4 py-6 text-muted-foreground">
                {t('result.noDates')}
              </p>
            )}

            {inSprint && (
              <div className="space-y-1 rounded-lg border bg-card px-4 py-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-medium">{t('inSprint.title')}</h3>
                  <Button type="button" variant="ghost" size="sm" disabled={refreshing} onClick={load}>
                    <RefreshCw className="size-3.5" />
                    {t('inSprint.refresh')}
                  </Button>
                </div>
                <p className="text-2xl font-semibold tracking-tight">
                  {points(inSprint.points)}
                </p>
                <p className="text-sm text-muted-foreground">
                  {t('inSprint.summary', {
                    count: inSprint.issues,
                    tracker: state.provider ? trackerNames[state.provider] : t('theTracker'),
                  })}
                  {inSprint.unestimated > 0 && ` ${t('inSprint.unestimated', { count: inSprint.unestimated })}`}
                </p>
                {fit && (
                  <p
                    role="status"
                    className={`font-medium ${fit.state === 'over' ? 'text-destructive' : ''}`}
                  >
                    {fitText(fit, inSprint.points)}
                  </p>
                )}
              </div>
            )}
          </div>
        </Section>

        {(state.canAddStories || state.added.length > 0) && (
          <Section
            title={t('poker.title')}
            description={t('poker.description')}
          >
            <div className="space-y-6">
              {state.canAddStories && <AddStories plan={state} onAdded={load} />}
              {state.added.length > 0 && (
                <div className="space-y-2">
                  <h3 className="font-medium">{t('poker.added')}</h3>
                  <ul className="divide-y overflow-hidden rounded-lg border bg-card">
                    {state.added.map((story) => (
                      <li key={`${story.key}-${story.addedAt}`} className="px-4 py-2.5 text-sm">
                        <span className="font-semibold text-muted-foreground">{story.key}</span>{' '}
                        <span className="wrap-anywhere">{story.title}</span>
                        {story.estimate && <span className="text-muted-foreground"> · {story.estimate}</span>}
                        <span className="text-muted-foreground"> · {t('poker.addedTag')}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </Section>
        )}

        <Section title={t('confidence.title')} description={t('confidence.description')}>
          {state.confidenceVote ? (
            <ConfidenceVotePanel voteId={state.confidenceVote.id} compact showFullViewLink />
          ) : (
            <StartConfidenceVoteCard
              canStart={state.canEditSettings}
              pending={startingConfidence}
              onStart={async () => {
                setStartingConfidence(true);
                try {
                  await api<{ id: string }>('POST', `/api/capacity/plans/${id}/confidence-vote`, {});
                  setError(undefined);
                } catch (failure) {
                  setError((failure as Error).message);
                } finally {
                  setStartingConfidence(false);
                }
              }}
            />
          )}
        </Section>
      </Sections>
    </>
  );
}

/** Two dates for a sprint that the tracker gave none. */
function DatesForm({ onSave }: { onSave: (startDate: string, endDate: string) => void }) {
  const { t } = useTranslation('capacity');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(start, end);
      }}
    >
      <label className="space-y-1.5 text-sm">
        <span className="block font-medium">{t('dates.start')}</span>
        <input
          type="date"
          required
          value={start}
          onChange={(event) => setStart(event.target.value)}
          className="h-8 pointer-coarse:h-10 rounded-lg border border-input bg-transparent px-2.5 text-base md:text-sm"
        />
      </label>
      <label className="space-y-1.5 text-sm">
        <span className="block font-medium">{t('dates.end')}</span>
        <input
          type="date"
          required
          value={end}
          min={start || undefined}
          onChange={(event) => setEnd(event.target.value)}
          className="h-8 pointer-coarse:h-10 rounded-lg border border-input bg-transparent px-2.5 text-base md:text-sm"
        />
      </label>
      <Button type="submit">{t('dates.save')}</Button>
    </form>
  );
}
