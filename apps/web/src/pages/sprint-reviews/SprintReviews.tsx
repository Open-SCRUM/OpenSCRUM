import type {
  SprintGoalOutcome,
  SprintListing,
  SprintReviewSummary as ReviewSummary,
  TrackerProvider,
  TrackerSprint,
} from '@openscrum/shared';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { MeetingList, MeetingRow } from '../../components/MeetingRow.tsx';
import { api, errorMessage } from '../../api.ts';
import { Button, ErrorMessage, PageHeader } from '../../ui.tsx';
import { ArchivedMeetings } from '../meeting/ArchivedMeetings.tsx';
import { MeetingMenu, TeamFilter, TeamPicker, useTeamLabel } from '../teams/TeamControls.tsx';
import { startTeam, useStartTeam, useTeamFilter, useTeams, type InTeam } from '../teams/useTeams.ts';

type TrackerChoice = { provider: TrackerProvider; name: string; projectName: string };

const outcomeBadgeStyle: Record<SprintGoalOutcome, string> = {
  met: 'border-transparent bg-success-soft text-success-text',
  'partially-met': 'border-transparent bg-warning-soft text-warning-text',
  missed: 'border-transparent bg-danger-soft text-danger-text',
};

/**
 * The organisation's Sprint review meetings, newest first, or with `?archived`,
 * the archived reviews instead.
 */
export function SprintReviews() {
  const { t } = useTranslation('sprint-reviews');
  const navigate = useNavigate();
  const idPrefix = useId();
  const archived = useSearchParams()[0].has('archived');
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  const [meetings, setMeetings] = useState<(ReviewSummary & InTeam)[]>();
  const { teams, defaultTeamId } = useTeams();
  const [startIn, setStartIn] = useStartTeam(defaultTeamId);
  const teamFilter = useTeamFilter(teams);
  const teamLabel = useTeamLabel(teams);

  // Start form state
  const [name, setName] = useState('');
  const [sprintGoal, setSprintGoal] = useState('');
  const [trackers, setTrackers] = useState<TrackerChoice[]>([]);
  const [provider, setProvider] = useState<TrackerProvider | ''>('');
  const [boardId, setBoardId] = useState('');
  const [listing, setListing] = useState<SprintListing>();
  const [sprintId, setSprintId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(() => {
    api<(ReviewSummary & InTeam)[]>('GET', `/api/sprint-reviews?${teamFilter.query}`).then(
      setMeetings,
      () => setMeetings([]),
    );
  }, [teamFilter.query]);

  useEffect(() => {
    if (!archived) load();
  }, [archived, load]);

  // Load trackers for the selected team so the user can optionally link a sprint.
  useEffect(() => {
    setTrackers([]);
    setProvider('');
    setBoardId('');
    setListing(undefined);
    setSprintId('');
    const teamParam = startIn && startIn !== 'organisation' ? `?team=${encodeURIComponent(startIn)}` : '';
    if (!teamParam) return;
    api<TrackerChoice[]>('GET', `/api/sprint-reviews/trackers${teamParam}`).then(
      (found) => setTrackers(found),
      () => setTrackers([]),
    );
  }, [startIn]);

  // Load sprints when a tracker (and optional Jira/Azure board) is chosen.
  useEffect(() => {
    setListing(undefined);
    setSprintId('');
    if (!provider || !startIn || startIn === 'organisation') return;
    const params = new URLSearchParams({ team: startIn, provider, ...(boardId ? { board: boardId } : {}) });
    api<SprintListing>('GET', `/api/sprint-reviews/sprints?${params}`).then(
      (found) => setListing(found),
      () => setListing(undefined),
    );
  }, [provider, boardId, startIn]);

  const selectedSprint: TrackerSprint | undefined =
    listing?.kind === 'sprints' ? listing.sprints.find((entry) => entry.id === sprintId) : undefined;

  const moveTo = async (id: string, teamId: string | null) => {
    await errorMessage(api('POST', `/api/sprint-reviews/${id}/team`, { teamId }));
    load();
  };

  if (archived) {
    return (
      <ArchivedMeetings
        listPath="/api/sprint-reviews"
        openPath={(id) => `/sprint-reviews/${id}`}
        backTo="/sprint-reviews"
        backLabel={t('list.all')}
        title={t('list.archivedTitle')}
        empty={t('list.archivedEmpty')}
      />
    );
  }

  const handleStart = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSubmitting(true);
    setError(undefined);
    try {
      const sprint =
        provider && selectedSprint
          ? {
              provider,
              sprintId: selectedSprint.id,
              boardId: listing?.kind === 'sprints' ? listing.boardId : null,
              sprintName: selectedSprint.name,
            }
          : null;
      const meeting = await api<{ id: string }>('POST', '/api/sprint-reviews', {
        name: trimmed,
        ...startTeam(startIn),
        ...(sprintGoal.trim() ? { sprintGoal: sprintGoal.trim() } : {}),
        ...(sprint ? { sprint } : {}),
      });
      navigate(`/sprint-reviews/${meeting.id}`);
    } catch (failure) {
      setError((failure as Error).message);
      setSubmitting(false);
    }
  };

  return (
    <>
      <PageHeader title={t('list.title')} description={t('list.description')}>
        <form onSubmit={handleStart} className="w-full space-y-3 sm:w-96">
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-name`}>{t('list.startLabel')}</Label>
            <div className="flex gap-2">
              <Input
                id={`${idPrefix}-name`}
                placeholder={t('list.startPlaceholder')}
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
              <Button type="submit" disabled={submitting}>
                {t('list.start')}
              </Button>
            </div>
          </div>
          <TeamPicker id="sprint-review-team" teams={teams} value={startIn} onChange={setStartIn} />
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-goal`}>{t('list.goalLabel')}</Label>
            <Input
              id={`${idPrefix}-goal`}
              placeholder={t('list.goalPlaceholder')}
              maxLength={500}
              value={sprintGoal}
              onChange={(event) => setSprintGoal(event.target.value)}
            />
          </div>
          {trackers.length > 0 && (
            <div className="space-y-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-tracker`}>{t('list.trackerLabel')}</Label>
                <NativeSelect
                  id={`${idPrefix}-tracker`}
                  value={provider}
                  onChange={(event) => {
                    setProvider(event.target.value as TrackerProvider | '');
                    setBoardId('');
                  }}
                >
                  <NativeSelectOption value="">{t('list.noSprint')}</NativeSelectOption>
                  {trackers.map((entry) => (
                    <NativeSelectOption key={entry.provider} value={entry.provider}>
                      {t('list.trackerOption', { tracker: entry.name, project: entry.projectName })}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              {listing?.kind === 'choose-board' && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${idPrefix}-board`}>{t('list.boardLabel')}</Label>
                  <NativeSelect
                    id={`${idPrefix}-board`}
                    value={boardId}
                    onChange={(event) => setBoardId(event.target.value)}
                  >
                    <NativeSelectOption value="">{t('list.chooseBoard')}</NativeSelectOption>
                    {listing.boards.map((board) => (
                      <NativeSelectOption key={board.id} value={board.id}>
                        {board.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
              )}
              {listing?.kind === 'sprints' && listing.sprints.length > 0 && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${idPrefix}-sprint`}>{t('list.sprintLabel')}</Label>
                  <NativeSelect
                    id={`${idPrefix}-sprint`}
                    value={sprintId}
                    onChange={(event) => {
                      const nextId = event.target.value;
                      setSprintId(nextId);
                      const chosen = listing.sprints.find((entry) => entry.id === nextId);
                      if (chosen && !name.trim()) setName(chosen.name);
                    }}
                  >
                    <NativeSelectOption value="">{t('list.chooseSprint')}</NativeSelectOption>
                    {listing.sprints.map((sprint) => (
                      <NativeSelectOption key={sprint.id} value={sprint.id}>
                        {t('list.sprintOption', { name: sprint.name, state: t(`sprintState.${sprint.state}`) })}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
              )}
              {listing?.kind === 'none' && (
                <p className="text-xs text-muted-foreground">{listing.message}</p>
              )}
            </div>
          )}
          <ErrorMessage>{error}</ErrorMessage>
        </form>
      </PageHeader>

      <section aria-labelledby="sprint-reviews-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 id="sprint-reviews-heading" className="font-semibold">
            {t('list.heading')}
          </h2>
          <div className="flex items-center gap-4">
            <TeamFilter teams={teams} value={teamFilter.filter} onChange={teamFilter.change} />
            <Link
              to="/sprint-reviews?archived"
              className="text-sm text-muted-foreground underline-offset-2 hover:underline"
            >
              {t('list.archived')}
            </Link>
          </div>
        </div>
        {notice && (
          <Alert role="status">
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        )}
        {meetings?.length === 0 && (
          <p className="rounded-lg border border-dashed px-4 py-10 text-center text-muted-foreground">
            {teamFilter.filter !== 'all' ? t('list.emptyTeam') : t('list.empty')}
          </p>
        )}
        {meetings && meetings.length > 0 && (
          <MeetingList>
            {meetings.map((meeting) => (
              <MeetingRow
                key={meeting.id}
                to={`/sprint-reviews/${meeting.id}`}
                name={meeting.name}
                date={{ at: meeting.createdAt }}
                team={teamLabel(meeting.teamId)}
                badges={
                  <>
                    {meeting.sprintName && <Badge variant="secondary">{meeting.sprintName}</Badge>}
                    {meeting.goalOutcome && (
                      <Badge variant="secondary" className={outcomeBadgeStyle[meeting.goalOutcome]}>
                        {t(`goal.outcomes.${meeting.goalOutcome}`)}
                      </Badge>
                    )}
                  </>
                }
                action={
                  <MeetingMenu
                    teams={teams}
                    teamId={meeting.teamId}
                    meetingName={meeting.name}
                    onMove={(teamId) => moveTo(meeting.id, teamId)}
                  />
                }
              />
            ))}
          </MeetingList>
        )}
      </section>
    </>
  );
}
