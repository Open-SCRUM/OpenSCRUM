import {
  trackerNames,
  type CapacityState,
  type SprintListing,
  type TrackerProvider,
  type TrackerSprint,
} from '@openscrum/shared';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { api } from '../../api.ts';
import { Button, ErrorMessage, Section, Sections } from '../../ui.tsx';
import { useTeams } from '../teams/useTeams.ts';
import { useCapacityFormat } from './format.ts';

type TeamTracker = { provider: TrackerProvider; name: string; projectName: string };
type RecentPlan = { id: string; name: string; startDate: string | null; endDate: string | null };

/**
 * Where capacity planning starts: the team (or the whole organisation), then
 * the sprint, either one from the team's tracker or a start and end date.
 * Opening a sprint that was planned before shows the same numbers.
 */
export function ChooseSprint({ team, onTeam }: { team: string; onTeam: (team: string) => void }) {
  const { t } = useTranslation('capacity');
  const { showRange } = useCapacityFormat();
  const navigate = useNavigate();
  const { teams, loaded } = useTeams();
  const [error, setError] = useState<string>();
  const [trackers, setTrackers] = useState<TeamTracker[]>();
  const [provider, setProvider] = useState<TrackerProvider>();
  const [boardId, setBoardId] = useState<string>();
  const [listing, setListing] = useState<SprintListing | { error: string }>();
  const [recent, setRecent] = useState<RecentPlan[]>([]);
  // Set when the recent plans could not be loaded, so it is not mistaken for there being none.
  const [recentFailed, setRecentFailed] = useState(false);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');

  const loadRecent = useCallback(() => {
    api<RecentPlan[]>('GET', `/api/capacity/plans?team=${team}`).then(
      (plans) => {
        setRecentFailed(false);
        setRecent(plans);
      },
      () => {
        setRecent([]);
        setRecentFailed(true);
      },
    );
  }, [team]);

  // The trackers the team has a default in, and the plans made lately.
  useEffect(() => {
    setTrackers(undefined);
    setProvider(undefined);
    setBoardId(undefined);
    setListing(undefined);
    api<TeamTracker[]>('GET', `/api/capacity/trackers?team=${team}`).then(
      (found) => {
        setTrackers(found);
        setProvider(found[0]?.provider);
      },
      () => setTrackers([]),
    );
    setRecentFailed(false);
    loadRecent();
  }, [team, loadRecent]);

  // The tracker's sprints, for the tracker chosen (and the board, when there is a choice of them).
  useEffect(() => {
    if (!provider) return;
    setListing(undefined);
    const board = boardId ? `&board=${boardId}` : '';
    api<SprintListing>('GET', `/api/capacity/sprints?team=${team}&provider=${provider}${board}`).then(
      setListing,
      (failure: Error) => setListing({ error: failure.message }),
    );
  }, [team, provider, boardId]);

  const open = async (sprint: object) => {
    setError(undefined);
    try {
      const plan = await api<CapacityState>('POST', '/api/capacity/plans', {
        teamId: team === 'organisation' ? null : team,
        sprint,
      });
      navigate(`/capacity/${plan.id}`);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  const openTracked = (sprint: TrackerSprint, boards: string | null) =>
    open({
      kind: 'tracker',
      provider,
      sprintId: sprint.id,
      boardId: boards,
      name: sprint.name,
      startDate: sprint.startDate,
      endDate: sprint.endDate,
    });

  const sprints = listing && 'kind' in listing ? listing : undefined;
  const teamSelect = 'capacity-team';

  return (
    <Sections>
      <Section title={t('team.title')} description={t('team.description')}>
        <div className="space-y-2">
          <Label htmlFor={teamSelect}>{t('team.label')}</Label>
          <NativeSelect
            id={teamSelect}
            className="w-full sm:w-80"
            value={team}
            onChange={(event) => onTeam(event.target.value)}
          >
            <option value="organisation">{t('team.wholeOrganisation')}</option>
            {teams.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </NativeSelect>
          {loaded && teams.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {t('team.none')}
            </p>
          )}
        </div>
      </Section>

      <Section
        title={t('sprint.title')}
        description={
          trackers && trackers.length > 0 ? t('sprint.descriptionTracker') : t('sprint.descriptionDates')
        }
      >
        <div className="space-y-8">
          <ErrorMessage>{error}</ErrorMessage>

          {trackers && trackers.length > 0 && (
            <div className="space-y-4">
              {trackers.length > 1 && (
                <div className="space-y-2">
                  <Label htmlFor="capacity-tracker">{t('sprint.tracker')}</Label>
                  <NativeSelect
                    id="capacity-tracker"
                    className="w-full sm:w-80"
                    value={provider ?? ''}
                    onChange={(event) => {
                      setBoardId(undefined);
                      setProvider(event.target.value as TrackerProvider);
                    }}
                  >
                    {trackers.map((entry) => (
                      <option key={entry.provider} value={entry.provider}>
                        {t('sprint.trackerOption', { tracker: entry.name, project: entry.projectName })}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              )}
              {provider && listing === undefined && <p className="text-muted-foreground">{t('sprint.reading')}</p>}
              {listing && 'error' in listing && <ErrorMessage>{listing.error}</ErrorMessage>}
              {sprints?.kind === 'none' && <p className="text-muted-foreground">{sprints.message}</p>}
              {sprints?.kind === 'choose-board' && (
                <div className="space-y-2">
                  <Label htmlFor="capacity-board">{t('sprint.chooseBoardLabel')}</Label>
                  <NativeSelect
                    id="capacity-board"
                    className="w-full sm:w-80"
                    value=""
                    onChange={(event) => setBoardId(event.target.value)}
                  >
                    <option value="">{t('sprint.chooseBoard')}</option>
                    {sprints.boards.map((board) => (
                      <option key={board.id} value={board.id}>
                        {board.name}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              )}
              {sprints?.kind === 'sprints' &&
                (sprints.sprints.length === 0 ? (
                  <p className="text-muted-foreground">
                    {t(provider === 'linear' ? 'sprint.noneCycle' : 'sprint.noneSprint')}
                  </p>
                ) : (
                  <ul className="divide-y overflow-hidden rounded-lg border bg-card">
                    {sprints.sprints.map((sprint) => (
                      <li key={sprint.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                        <div className="min-w-0 flex-1 basis-48">
                          <p className="font-medium wrap-anywhere">{sprint.name}</p>
                          <p className="text-sm text-muted-foreground">
                            {sprint.state === 'active' ? t('sprint.active') : t('sprint.upcoming')}
                            {' · '}
                            {sprint.startDate && sprint.endDate
                              ? showRange(sprint.startDate, sprint.endDate)
                              : t('sprint.noDates', { tracker: provider ? trackerNames[provider] : t('theTracker') })}
                          </p>
                        </div>
                        <Button type="button" variant="outline" onClick={() => openTracked(sprint, sprints.boardId)}>
                          {t(provider === 'linear' ? 'sprint.planCycle' : 'sprint.planSprint')}
                        </Button>
                      </li>
                    ))}
                  </ul>
                ))}
            </div>
          )}

          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              open({ kind: 'dates', startDate: start, endDate: end });
            }}
          >
            <h3 className="font-medium">{t('sprint.orEnterDates')}</h3>
            <div className="flex flex-wrap items-end gap-3">
              <label className="space-y-1.5 text-sm">
                <span className="block font-medium">{t('sprint.start')}</span>
                <input
                  type="date"
                  required
                  value={start}
                  onChange={(event) => setStart(event.target.value)}
                  className="h-8 pointer-coarse:h-10 rounded-lg border border-input bg-transparent px-2.5 text-base md:text-sm"
                />
              </label>
              <label className="space-y-1.5 text-sm">
                <span className="block font-medium">{t('sprint.end')}</span>
                <input
                  type="date"
                  required
                  value={end}
                  min={start || undefined}
                  onChange={(event) => setEnd(event.target.value)}
                  className="h-8 pointer-coarse:h-10 rounded-lg border border-input bg-transparent px-2.5 text-base md:text-sm"
                />
              </label>
              <Button type="submit">{t('sprint.planDates')}</Button>
            </div>
            <p className="text-sm text-muted-foreground">{t('sprint.workingDays')}</p>
          </form>
        </div>
      </Section>

      {recentFailed && (
        <Section title={t('recent.title')} description={t('recent.description')}>
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              {t('recent.loadFailed')}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setRecentFailed(false);
                  loadRecent();
                }}
              >
                {t('velocity.tryAgain')}
              </Button>
            </AlertDescription>
          </Alert>
        </Section>
      )}

      {recent.length > 0 && (
        <Section title={t('recent.title')} description={t('recent.description')}>
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {recent.map((plan) => (
              <li key={plan.id}>
                <button
                  type="button"
                  className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  onClick={() => navigate(`/capacity/${plan.id}`)}
                >
                  <span className="font-medium wrap-anywhere">{plan.name}</span>
                  {plan.startDate && plan.endDate && (
                    <span className="shrink-0 text-sm text-muted-foreground">
                      {showRange(plan.startDate, plan.endDate)}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </Sections>
  );
}
