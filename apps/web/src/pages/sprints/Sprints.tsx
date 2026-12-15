import {
  SPRINT_STATUSES,
  trackerNames,
  type SprintGoalOutcome,
  type SprintListing,
  type SprintStatus,
  type SprintSummaryRow,
  type TrackerProvider,
  type TrackerSprint,
} from '@openscrum/shared';
import { CalendarRange, Plus, TrendingUp } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { api, errorMessage } from '../../api.ts';
import { Button, ErrorMessage, PageHeader, PageTitle } from '../../ui.tsx';
import { TeamFilter, TeamPicker, useTeamLabel } from '../teams/TeamControls.tsx';
import { startTeam, useStartTeam, useTeamFilter, useTeams } from '../teams/useTeams.ts';

type TrackerChoice = { provider: TrackerProvider; name: string; projectName: string };

const statusBadgeStyle: Record<SprintStatus, string> = {
  planned: 'border-transparent bg-raised text-fg-secondary',
  active: 'border-transparent bg-brand-soft text-brand-text',
  completed: 'border-transparent bg-success-soft text-success-text',
};

const outcomeBadgeStyle: Record<SprintGoalOutcome, string> = {
  met: 'border-transparent bg-success-soft text-success-text',
  'partially-met': 'border-transparent bg-warning-soft text-warning-text',
  missed: 'border-transparent bg-danger-soft text-danger-text',
};

/**
 * The organisation's Sprint hubs, newest first, or with `?archived`, the
 * archived sprints instead.
 */
export function Sprints() {
  const { t } = useTranslation('sprints');
  const navigate = useNavigate();
  const idPrefix = useId();
  const [searchParams, setSearchParams] = useSearchParams();
  const archived = searchParams.has('archived');

  const [sprints, setSprints] = useState<SprintSummaryRow[]>();
  const { teams, defaultTeamId } = useTeams();
  const [startIn, setStartIn] = useStartTeam(defaultTeamId);
  const teamFilter = useTeamFilter(teams);
  const teamLabel = useTeamLabel(teams);

  // Create sprint form
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [status, setStatus] = useState<SprintStatus>('active');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [trackers, setTrackers] = useState<TrackerChoice[]>([]);
  const [provider, setProvider] = useState<TrackerProvider | ''>('');
  const [boardId, setBoardId] = useState('');
  const [listing, setListing] = useState<SprintListing>();
  const [externalSprintId, setExternalSprintId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(() => {
    const params = new URLSearchParams(teamFilter.query);
    if (archived) params.set('archived', 'true');
    api<SprintSummaryRow[]>('GET', `/api/sprints?${params}`).then(setSprints, () => setSprints([]));
  }, [teamFilter.query, archived]);

  useEffect(() => {
    load();
  }, [load]);

  // Load trackers for the selected team
  useEffect(() => {
    setTrackers([]);
    setProvider('');
    setBoardId('');
    setListing(undefined);
    setExternalSprintId('');
    if (!startIn || startIn === 'organisation') return;
    api<TrackerChoice[]>('GET', `/api/sprints/trackers?team=${encodeURIComponent(startIn)}`).then(
      setTrackers,
      () => setTrackers([]),
    );
  }, [startIn]);

  // Load sprints from the chosen tracker
  useEffect(() => {
    setListing(undefined);
    setExternalSprintId('');
    if (!provider || !startIn || startIn === 'organisation') return;
    const params = new URLSearchParams({ team: startIn, provider, ...(boardId ? { board: boardId } : {}) });
    api<SprintListing>('GET', `/api/sprints/tracker-sprints?${params}`).then(
      setListing,
      () => setListing(undefined),
    );
  }, [provider, boardId, startIn]);

  const selectedTrackerSprint: TrackerSprint | undefined =
    listing?.kind === 'sprints' ? listing.sprints.find((entry) => entry.id === externalSprintId) : undefined;

  const chooseTrackerSprint = (id: string) => {
    setExternalSprintId(id);
    if (listing?.kind !== 'sprints') return;
    const found = listing.sprints.find((entry) => entry.id === id);
    if (!found) return;
    if (!name.trim()) setName(found.name);
    if (found.startDate) setStartDate(found.startDate);
    if (found.endDate) setEndDate(found.endDate);
    setStatus(found.state === 'closed' ? 'completed' : found.state === 'future' ? 'planned' : 'active');
  };

  const createSprint = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSubmitting(true);
    setError(undefined);
    try {
      const created = await api<{ id: string }>('POST', '/api/sprints', {
        name: trimmed,
        goal: goal.trim(),
        status,
        startDate: startDate || null,
        endDate: endDate || null,
        teamId: startTeam(startIn),
        ...(provider && selectedTrackerSprint
          ? {
              tracker: {
                provider,
                sprintId: selectedTrackerSprint.id,
                boardId: listing?.kind === 'sprints' ? listing.boardId : boardId || null,
                name: selectedTrackerSprint.name,
              },
            }
          : {}),
      });
      navigate(`/sprints/${created.id}`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSubmitting(false);
    }
  };

  const toggleArchived = (next: boolean) => {
    const nextParams = new URLSearchParams(searchParams);
    if (next) nextParams.set('archived', '1');
    else nextParams.delete('archived');
    setSearchParams(nextParams);
  };

  const archiveOrRestore = async (sprint: SprintSummaryRow) => {
    const action = sprint.archivedAt ? 'restore' : 'archive';
    const failure = await errorMessage(api('POST', `/api/sprints/${sprint.id}/${action}`));
    if (failure) setError(failure);
    else load();
  };

  return (
    <div className="space-y-6">
      <PageTitle title={t('title')} />
      <PageHeader title={t('title')} description={t('subtitle')}>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link to="/insights">
              <TrendingUp className="size-4" aria-hidden />
              {t('actions.insights')}
            </Link>
          </Button>
          <div className="inline-flex rounded-md border bg-panel p-0.5">
            <Button
              type="button"
              variant={archived ? 'ghost' : 'secondary'}
              size="sm"
              onClick={() => toggleArchived(false)}
            >
              {t('actions.all')}
            </Button>
            <Button
              type="button"
              variant={archived ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => toggleArchived(true)}
            >
              {t('actions.archived')}
            </Button>
          </div>
          {!archived && (
            <Button type="button" onClick={() => setCreatingOpen((open) => !open)}>
              <Plus className="size-4" aria-hidden />
              {t('actions.new')}
            </Button>
          )}
        </div>
      </PageHeader>

      {error && <ErrorMessage>{error}</ErrorMessage>}

      {creatingOpen && !archived && (
        <form onSubmit={createSprint} className="space-y-4 rounded-lg border bg-card p-5">
          <h2 className="text-base font-semibold">{t('form.heading')}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-name`}>{t('form.name')}</Label>
              <Input
                id={`${idPrefix}-name`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('form.namePlaceholder')}
                required
                maxLength={200}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-status`}>{t('form.status')}</Label>
              <NativeSelect
                id={`${idPrefix}-status`}
                value={status}
                onChange={(e) => setStatus(e.target.value as SprintStatus)}
              >
                {SPRINT_STATUSES.map((entry) => (
                  <NativeSelectOption key={entry} value={entry}>
                    {t(`status.${entry}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>

            {teams.length > 0 && (
              <div className="space-y-1.5">
                <TeamPicker id={`${idPrefix}-team`} teams={teams} value={startIn} onChange={setStartIn} />
              </div>
            )}

            {trackers.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-tracker`}>{t('form.tracker')}</Label>
                <NativeSelect
                  id={`${idPrefix}-tracker`}
                  value={provider}
                  onChange={(e) => {
                    setProvider(e.target.value as TrackerProvider | '');
                    setBoardId('');
                  }}
                >
                  <NativeSelectOption value="">{t('form.noTracker')}</NativeSelectOption>
                  {trackers.map((tracker) => (
                    <NativeSelectOption key={tracker.provider} value={tracker.provider}>
                      {tracker.name} ({tracker.projectName})
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}

            {listing?.kind === 'choose-board' && (
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-board`}>{t('form.board')}</Label>
                <NativeSelect
                  id={`${idPrefix}-board`}
                  value={boardId}
                  onChange={(e) => setBoardId(e.target.value)}
                >
                  <NativeSelectOption value="">{t('form.chooseBoard')}</NativeSelectOption>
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
                <Label htmlFor={`${idPrefix}-sprint`}>{t('form.sprint')}</Label>
                <NativeSelect
                  id={`${idPrefix}-sprint`}
                  value={externalSprintId}
                  onChange={(e) => chooseTrackerSprint(e.target.value)}
                >
                  <NativeSelectOption value="">{t('form.chooseSprint')}</NativeSelectOption>
                  {listing.sprints.map((entry) => (
                    <NativeSelectOption key={entry.id} value={entry.id}>
                      {entry.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-start`}>{t('form.startDate')}</Label>
              <Input
                id={`${idPrefix}-start`}
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-end`}>{t('form.endDate')}</Label>
              <Input
                id={`${idPrefix}-end`}
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-goal`}>{t('form.goal')}</Label>
            <Textarea
              id={`${idPrefix}-goal`}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder={t('form.goalPlaceholder')}
              rows={2}
              maxLength={2000}
            />
          </div>

          <div className="flex items-center gap-2">
            <Button type="submit" disabled={submitting || !name.trim()}>
              {submitting ? t('actions.creating') : t('actions.create')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setCreatingOpen(false)}>
              {t('actions.cancel')}
            </Button>
          </div>
        </form>
      )}

      {teams.length > 0 && <TeamFilter teams={teams} value={teamFilter.filter} onChange={teamFilter.change} />}

      {sprints && sprints.length === 0 ? (
        <div className="rounded-lg border border-dashed bg-panel px-6 py-10 text-center">
          <CalendarRange className="mx-auto mb-3 size-8 text-fg-muted" aria-hidden />
          <p className="mx-auto max-w-md text-sm text-fg-secondary">
            {archived ? t('list.emptyArchived') : t('list.empty')}
          </p>
        </div>
      ) : (
        <ul className="divide-y overflow-hidden rounded-lg border bg-card">
          {(sprints ?? []).map((sprint) => {
            const label = teamLabel(sprint.teamId);
            return (
              <li key={sprint.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/sprints/${sprint.id}`}
                      className="font-semibold text-fg hover:text-brand-text hover:underline"
                    >
                      {sprint.name}
                    </Link>
                    <Badge variant="secondary" className={statusBadgeStyle[sprint.status]}>
                      {t(`status.${sprint.status}`)}
                    </Badge>
                    {sprint.goalOutcome && (
                      <Badge variant="secondary" className={outcomeBadgeStyle[sprint.goalOutcome]}>
                        {t(`goal.outcomes.${sprint.goalOutcome}`)}
                      </Badge>
                    )}
                    {label && <Badge variant="outline">{label}</Badge>}
                    {sprint.tracker && (
                      <Badge variant="outline">
                        {trackerNames[sprint.tracker.provider]}: {sprint.tracker.name}
                      </Badge>
                    )}
                  </div>
                  {sprint.goal && (
                    <p className="line-clamp-1 text-sm text-fg-secondary">{sprint.goal}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                    {sprint.startDate && sprint.endDate && (
                      <span>{t('list.dates', { start: sprint.startDate, end: sprint.endDate })}</span>
                    )}
                    <span>{t('list.ceremonies', { count: sprint.ceremoniesCount })}</span>
                    {sprint.openActionsCount > 0 && (
                      <span>{t('list.openActions', { count: sprint.openActionsCount })}</span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => archiveOrRestore(sprint)}>
                    {sprint.archivedAt ? t('actions.restore') : t('actions.archive')}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
