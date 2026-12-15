import {
  SPRINT_CEREMONY_KINDS,
  SPRINT_STATUSES,
  trackerNames,
  type SprintActionItem,
  type SprintCeremonyKind,
  type SprintDetail,
  type SprintDigest,
  type SprintGoalOutcome,
  type SprintLinkableMeeting,
  type SprintStatus,
} from '@openscrum/shared';
import { ArrowLeft, FileText, Hand, Link2, Pencil, Plus, Trash2, TrendingUp, Unlink } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { api, errorMessage } from '../../api.ts';
import { MeetingTile } from '../../components/MeetingTile.tsx';
import { SummaryExport } from '../../components/SummaryExport.tsx';
import { Button, ErrorMessage, PageTitle } from '../../ui.tsx';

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

function actionMeetingPath(item: SprintActionItem) {
  switch (item.kind) {
    case 'retrospective':
      return `/retrospectives/${item.meetingId}`;
    case 'sprint-review':
      return `/sprint-reviews/${item.meetingId}`;
    case 'health-check':
      return `/health-checks/${item.meetingId}`;
    case 'standup':
      return `/standups/${item.meetingId}`;
    case 'confidence-vote':
      return `/confidence-votes/${item.meetingId}`;
  }
}

/**
 * Single Sprint hub view: links a sprint's capacity plan, planning poker
 * sessions, refinement meetings, daily stand-ups, sprint reviews,
 * retrospectives, health checks, action items, and combined Sprint digest.
 */
export function SprintHub() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation('sprints');
  const navigate = useNavigate();
  const idPrefix = useId();

  const [sprint, setSprint] = useState<SprintDetail>();
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string>();

  // Edit form
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [status, setStatus] = useState<SprintStatus>('active');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [saving, setSaving] = useState(false);

  // Starting / linking ceremonies
  const [startingKind, setStartingKind] = useState<SprintCeremonyKind | null>(null);
  const [startingConfidence, setStartingConfidence] = useState(false);
  const [linkingKind, setLinkingKind] = useState<SprintCeremonyKind | null>(null);
  const [linkable, setLinkable] = useState<SprintLinkableMeeting[]>([]);
  const [selectedMeetingId, setSelectedMeetingId] = useState('');

  // Combined Sprint digest
  const [showDigest, setShowDigest] = useState(false);
  const [digest, setDigest] = useState<SprintDigest>();

  const load = useCallback(() => {
    if (!id) return;
    api<SprintDetail>('GET', `/api/sprints/${id}`).then(
      (data) => {
        setSprint(data);
        setName(data.name);
        setGoal(data.goal);
        setStatus(data.status);
        setStartDate(data.startDate ?? '');
        setEndDate(data.endDate ?? '');
        setNotFound(false);
      },
      () => setNotFound(true),
    );
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!showDigest || !id || !sprint) return;
    api<SprintDigest>('GET', `/api/sprints/${id}/summary`).then(
      setDigest,
      (failure: Error) => setError(failure.message),
    );
  }, [showDigest, id, sprint]);

  const openLinker = async (kind: SprintCeremonyKind) => {
    if (!id) return;
    if (linkingKind === kind) {
      setLinkingKind(null);
      return;
    }
    setLinkingKind(kind);
    setSelectedMeetingId('');
    setLinkable([]);
    try {
      const rows = await api<SprintLinkableMeeting[]>(
        'GET',
        `/api/sprints/${id}/linkable?kind=${encodeURIComponent(kind)}`,
      );
      setLinkable(rows);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const saveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!id || !name.trim()) return;
    setSaving(true);
    setError(undefined);
    const failure = await errorMessage(
      api('PUT', `/api/sprints/${id}`, {
        name: name.trim(),
        goal: goal.trim(),
        status,
        startDate: startDate || null,
        endDate: endDate || null,
      }),
    );
    setSaving(false);
    if (failure) {
      setError(failure);
      return;
    }
    setEditing(false);
    load();
  };

  const startCeremony = async (kind: SprintCeremonyKind) => {
    if (!id) return;
    setStartingKind(kind);
    setError(undefined);
    try {
      const created = await api<{ id: string; path: string }>('POST', `/api/sprints/${id}/ceremonies/start`, {
        kind,
      });
      navigate(created.path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setStartingKind(null);
    }
  };

  const linkMeeting = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!id || !linkingKind || !selectedMeetingId) return;
    setError(undefined);
    const failure = await errorMessage(
      api('POST', `/api/sprints/${id}/ceremonies/link`, {
        kind: linkingKind,
        meetingId: selectedMeetingId,
      }),
    );
    if (failure) {
      setError(failure);
      return;
    }
    setLinkingKind(null);
    setSelectedMeetingId('');
    load();
  };

  const unlinkMeeting = async (kind: SprintCeremonyKind, meetingId: string) => {
    if (!id) return;
    setError(undefined);
    const failure = await errorMessage(api('DELETE', `/api/sprints/${id}/ceremonies/${kind}/${meetingId}`));
    if (failure) setError(failure);
    else load();
  };

  const toggleArchive = async () => {
    if (!id || !sprint) return;
    const action = sprint.archivedAt ? 'restore' : 'archive';
    const failure = await errorMessage(api('POST', `/api/sprints/${id}/${action}`));
    if (failure) setError(failure);
    else load();
  };

  const deleteSprint = async () => {
    if (!id) return;
    if (!window.confirm(t('actions.confirmDelete'))) return;
    const failure = await errorMessage(api('DELETE', `/api/sprints/${id}`));
    if (failure) setError(failure);
    else navigate('/sprints');
  };

  if (notFound) {
    return (
      <div className="space-y-4">
        <PageTitle title={t('notFound')} />
        <ErrorMessage>{t('notFound')}</ErrorMessage>
        <Link to="/sprints" className="inline-flex items-center gap-1.5 text-sm text-brand-text hover:underline">
          <ArrowLeft className="size-4" aria-hidden />
          {t('actions.backToList')}
        </Link>
      </div>
    );
  }

  if (!sprint) return null;

  const archived = sprint.archivedAt !== null;
  const reviewWithOutcome = sprint.sprintReviews.find((r) => r.goalOutcome !== null);
  const digestBase = `/api/sprints/${sprint.id}`;

  const renderCeremonyItems = (kind: SprintCeremonyKind) => {
    switch (kind) {
      case 'capacity':
        return sprint.capacityPlans.map((plan) => (
          <li key={plan.id} className="flex items-center justify-between gap-2 py-2 text-sm">
            <div className="min-w-0">
              <Link to={`/capacity/${plan.id}`} className="font-medium text-fg hover:text-brand-text hover:underline">
                {plan.name}
              </Link>
              <div className="flex flex-wrap gap-x-2 text-xs text-fg-muted">
                {plan.availablePersonDays !== null && (
                  <span>{t('ceremonies.stats.capacityDays', { days: plan.availablePersonDays })}</span>
                )}
                {plan.workingDays !== null && (
                  <span>{t('ceremonies.stats.workingDays', { count: plan.workingDays })}</span>
                )}
              </div>
            </div>
            {!archived && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t('ceremonies.unlinkAria', { name: plan.name })}
                onClick={() => unlinkMeeting(kind, plan.id)}
              >
                <Unlink className="size-3.5" aria-hidden />
              </Button>
            )}
          </li>
        ));
      case 'planning':
        return sprint.planningSessions.map((session) => (
          <li key={session.id} className="flex items-center justify-between gap-2 py-2 text-sm">
            <div className="min-w-0">
              <Link to={`/planning/${session.id}`} className="font-medium text-fg hover:text-brand-text hover:underline">
                {session.name}
              </Link>
              <div className="flex flex-wrap gap-x-2 text-xs text-fg-muted">
                <span>
                  {t('ceremonies.stats.planningEstimated', {
                    estimated: session.estimatedCount,
                    total: session.storyCount,
                  })}
                </span>
                {session.totalPoints !== null && (
                  <span>{t('ceremonies.stats.points', { points: session.totalPoints })}</span>
                )}
                {session.archivedAt && <span>{t('ceremonies.archived')}</span>}
              </div>
            </div>
            {!archived && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t('ceremonies.unlinkAria', { name: session.name })}
                onClick={() => unlinkMeeting(kind, session.id)}
              >
                <Unlink className="size-3.5" aria-hidden />
              </Button>
            )}
          </li>
        ));
      case 'refinement':
        return sprint.refinements.map((ref) => (
          <li key={ref.id} className="flex items-center justify-between gap-2 py-2 text-sm">
            <div className="min-w-0">
              <Link to={`/refinement/${ref.id}`} className="font-medium text-fg hover:text-brand-text hover:underline">
                {ref.name}
              </Link>
              <div className="flex flex-wrap gap-x-2 text-xs text-fg-muted">
                <span>
                  {t('ceremonies.stats.refinementReady', {
                    ready: ref.readyCount,
                    total: ref.storyCount,
                  })}
                </span>
                {ref.archivedAt && <span>{t('ceremonies.archived')}</span>}
              </div>
            </div>
            {!archived && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t('ceremonies.unlinkAria', { name: ref.name })}
                onClick={() => unlinkMeeting(kind, ref.id)}
              >
                <Unlink className="size-3.5" aria-hidden />
              </Button>
            )}
          </li>
        ));
      case 'standup':
        return sprint.standups.map((su) => (
          <li key={su.id} className="flex items-center justify-between gap-2 py-2 text-sm">
            <div className="min-w-0">
              <Link to={`/standups/${su.id}`} className="font-medium text-fg hover:text-brand-text hover:underline">
                {su.name}
              </Link>
              <div className="flex flex-wrap gap-x-2 text-xs text-fg-muted">
                {su.latestDay && <span>{t('ceremonies.stats.standupLatest', { day: su.latestDay })}</span>}
                {su.openBlockersCount > 0 && (
                  <span>{t('ceremonies.stats.openBlockers', { count: su.openBlockersCount })}</span>
                )}
              </div>
            </div>
            {!archived && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t('ceremonies.unlinkAria', { name: su.name })}
                onClick={() => unlinkMeeting(kind, su.id)}
              >
                <Unlink className="size-3.5" aria-hidden />
              </Button>
            )}
          </li>
        ));
      case 'sprint-review':
        return sprint.sprintReviews.map((rev) => (
          <li key={rev.id} className="flex items-center justify-between gap-2 py-2 text-sm">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to={`/sprint-reviews/${rev.id}`}
                  className="font-medium text-fg hover:text-brand-text hover:underline"
                >
                  {rev.name}
                </Link>
                {rev.goalOutcome && (
                  <Badge variant="secondary" className={outcomeBadgeStyle[rev.goalOutcome]}>
                    {t(`goal.outcomes.${rev.goalOutcome}`)}
                  </Badge>
                )}
              </div>
              <div className="flex flex-wrap gap-x-2 text-xs text-fg-muted">
                <span>
                  {t('ceremonies.stats.reviewDemoed', {
                    demoed: rev.demoedCount,
                    total: rev.itemCount,
                  })}
                </span>
                {rev.archivedAt && <span>{t('ceremonies.archived')}</span>}
              </div>
            </div>
            {!archived && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t('ceremonies.unlinkAria', { name: rev.name })}
                onClick={() => unlinkMeeting(kind, rev.id)}
              >
                <Unlink className="size-3.5" aria-hidden />
              </Button>
            )}
          </li>
        ));
      case 'retrospective':
        return sprint.retrospectives.map((retro) => (
          <li key={retro.id} className="flex items-center justify-between gap-2 py-2 text-sm">
            <div className="min-w-0">
              <Link
                to={`/retrospectives/${retro.id}`}
                className="font-medium text-fg hover:text-brand-text hover:underline"
              >
                {retro.name}
              </Link>
              <div className="flex flex-wrap gap-x-2 text-xs text-fg-muted">
                <span>{t('ceremonies.stats.retroCards', { count: retro.cardCount })}</span>
                {retro.openActionsCount > 0 && (
                  <span>{t('ceremonies.stats.openActions', { count: retro.openActionsCount })}</span>
                )}
                {retro.archivedAt && <span>{t('ceremonies.archived')}</span>}
              </div>
            </div>
            {!archived && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t('ceremonies.unlinkAria', { name: retro.name })}
                onClick={() => unlinkMeeting(kind, retro.id)}
              >
                <Unlink className="size-3.5" aria-hidden />
              </Button>
            )}
          </li>
        ));
      case 'health-check':
        return sprint.healthChecks.map((hc) => (
          <li key={hc.id} className="flex items-center justify-between gap-2 py-2 text-sm">
            <div className="min-w-0">
              <Link
                to={`/health-checks/${hc.id}`}
                className="font-medium text-fg hover:text-brand-text hover:underline"
              >
                {hc.name}
              </Link>
              <div className="flex flex-wrap gap-x-2 text-xs text-fg-muted">
                <span>{t('ceremonies.stats.healthAreas', { count: hc.areaCount })}</span>
                {hc.openActionsCount > 0 && (
                  <span>{t('ceremonies.stats.openActions', { count: hc.openActionsCount })}</span>
                )}
                {hc.archivedAt && <span>{t('ceremonies.archived')}</span>}
              </div>
            </div>
            {!archived && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t('ceremonies.unlinkAria', { name: hc.name })}
                onClick={() => unlinkMeeting(kind, hc.id)}
              >
                <Unlink className="size-3.5" aria-hidden />
              </Button>
            )}
          </li>
        ));
    }
  };

  return (
    <div className="space-y-6">
      <PageTitle title={sprint.name} />

      <div className="space-y-3">
        <Link to="/sprints" className="inline-flex items-center gap-1.5 text-sm text-fg-secondary hover:text-fg">
          <ArrowLeft className="size-4" aria-hidden />
          {t('actions.backToList')}
        </Link>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-fg">{sprint.name}</h1>
              <Badge variant="secondary" className={statusBadgeStyle[sprint.status]}>
                {t(`status.${sprint.status}`)}
              </Badge>
              {sprint.teamName && <Badge variant="outline">{sprint.teamName}</Badge>}
              {sprint.tracker && (
                <Badge variant="outline">
                  {trackerNames[sprint.tracker.provider]}: {sprint.tracker.name}
                </Badge>
              )}
            </div>
            {sprint.startDate && sprint.endDate && (
              <p className="text-sm text-fg-muted">
                {t('list.dates', { start: sprint.startDate, end: sprint.endDate })}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm">
              <Link to={sprint.teamId ? `/insights?team=${sprint.teamId}` : '/insights'}>
                <TrendingUp className="size-4" aria-hidden />
                {t('actions.insights')}
              </Link>
            </Button>
            <Button
              type="button"
              variant={showDigest ? 'secondary' : 'outline'}
              size="sm"
              onClick={() => setShowDigest((open) => !open)}
            >
              <FileText className="size-4" aria-hidden />
              {showDigest ? t('actions.hideDigest') : t('actions.digest')}
            </Button>
            {!archived && (
              <Button type="button" variant="outline" size="sm" onClick={() => setEditing((open) => !open)}>
                <Pencil className="size-4" aria-hidden />
                {t('actions.edit')}
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" onClick={toggleArchive}>
              {archived ? t('actions.restore') : t('actions.archive')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={deleteSprint}>
              <Trash2 className="size-4 text-danger-text" aria-hidden />
              <span className="sr-only">{t('actions.delete')}</span>
            </Button>
          </div>
        </div>
      </div>

      {error && <ErrorMessage>{error}</ErrorMessage>}

      {editing && !archived && (
        <form onSubmit={saveEdit} className="space-y-4 rounded-lg border bg-card p-5">
          <h2 className="text-base font-semibold">{t('form.editHeading')}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-edit-name`}>{t('form.name')}</Label>
              <Input
                id={`${idPrefix}-edit-name`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={200}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-edit-status`}>{t('form.status')}</Label>
              <NativeSelect
                id={`${idPrefix}-edit-status`}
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
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-edit-start`}>{t('form.startDate')}</Label>
              <Input
                id={`${idPrefix}-edit-start`}
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-edit-end`}>{t('form.endDate')}</Label>
              <Input
                id={`${idPrefix}-edit-end`}
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-edit-goal`}>{t('form.goal')}</Label>
            <Textarea
              id={`${idPrefix}-edit-goal`}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              rows={2}
              maxLength={2000}
            />
          </div>
          <div className="flex items-center gap-2">
            <Button type="submit" disabled={saving || !name.trim()}>
              {saving ? t('actions.saving') : t('actions.save')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
              {t('actions.cancel')}
            </Button>
          </div>
        </form>
      )}

      {showDigest && (
        <section aria-labelledby="sprint-digest-heading" className="space-y-4 rounded-lg border bg-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="sprint-digest-heading" className="text-lg font-semibold">
                {t('digest.title')}
              </h2>
              <p className="text-sm text-fg-secondary">{t('digest.subtitle')}</p>
            </div>
            {digest && (
              <SummaryExport base={digestBase} text={digest.text} markdown={`${digestBase}/summary.md`} />
            )}
          </div>
          {digest && (
            <pre className="overflow-x-auto rounded-md border bg-panel p-4 font-sans text-sm whitespace-pre-wrap text-fg">
              {digest.text}
            </pre>
          )}
        </section>
      )}

      {/* Sprint goal */}
      <section aria-labelledby="sprint-goal-heading" className="space-y-2 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="sprint-goal-heading" className="text-base font-semibold">
            {t('goal.heading')}
          </h2>
          {reviewWithOutcome?.goalOutcome && (
            <Badge variant="secondary" className={outcomeBadgeStyle[reviewWithOutcome.goalOutcome]}>
              {t(`goal.outcomes.${reviewWithOutcome.goalOutcome}`)}
            </Badge>
          )}
        </div>
        {sprint.goal ? (
          <p className="text-sm whitespace-pre-wrap text-fg">{sprint.goal}</p>
        ) : (
          <p className="text-sm text-fg-muted">{t('goal.empty')}</p>
        )}
        {reviewWithOutcome?.goalNotes && (
          <p className="text-sm whitespace-pre-wrap text-fg-secondary">{reviewWithOutcome.goalNotes}</p>
        )}
      </section>

      {/* Ceremonies grid */}
      <section aria-labelledby="ceremonies-heading" className="space-y-3">
        <h2 id="ceremonies-heading" className="text-lg font-semibold">
          {t('ceremonies.heading')}
        </h2>
        <div className="grid gap-4 md:grid-cols-2">
          {SPRINT_CEREMONY_KINDS.map((kind) => {
            const items = renderCeremonyItems(kind);
            return (
              <div key={kind} className="flex flex-col justify-between space-y-3 rounded-lg border bg-card p-4">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <MeetingTile type={kind} />
                      <h3 className="font-semibold text-fg">{t(`ceremonies.kinds.${kind}`)}</h3>
                    </div>
                    {!archived && (
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={startingKind !== null}
                          onClick={() => startCeremony(kind)}
                        >
                          <Plus className="size-3.5" aria-hidden />
                          {startingKind === kind ? t('ceremonies.starting') : t('ceremonies.start')}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => openLinker(kind)}
                        >
                          <Link2 className="size-3.5" aria-hidden />
                          {t('ceremonies.link')}
                        </Button>
                      </div>
                    )}
                  </div>

                  {linkingKind === kind && (
                    <form onSubmit={linkMeeting} className="flex flex-wrap items-center gap-2 rounded-md border bg-panel p-2.5">
                      {linkable.length === 0 ? (
                        <p className="text-xs text-fg-muted">{t('ceremonies.noLinkable')}</p>
                      ) : (
                        <>
                          <NativeSelect
                            aria-label={t('ceremonies.chooseMeeting')}
                            value={selectedMeetingId}
                            onChange={(e) => setSelectedMeetingId(e.target.value)}
                            className="min-w-0 flex-1"
                          >
                            <NativeSelectOption value="">{t('ceremonies.chooseMeeting')}</NativeSelectOption>
                            {linkable.map((m) => (
                              <NativeSelectOption key={m.id} value={m.id}>
                                {m.name}
                                {m.currentSprintName
                                  ? ` ${t('ceremonies.currentlyIn', { sprint: m.currentSprintName })}`
                                  : ''}
                              </NativeSelectOption>
                            ))}
                          </NativeSelect>
                          <Button type="submit" size="sm" disabled={!selectedMeetingId}>
                            {t('ceremonies.confirmLink')}
                          </Button>
                        </>
                      )}
                    </form>
                  )}

                  {items.length === 0 ? (
                    <p className="text-sm text-fg-muted">{t('ceremonies.noneLinked')}</p>
                  ) : (
                    <ul className="divide-y">{items}</ul>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Confidence votes */}
      <section aria-labelledby="sprint-confidence-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="sprint-confidence-heading" className="flex items-center gap-2 text-lg font-semibold">
            <Hand className="size-4 text-fg-muted" aria-hidden />
            {t('confidence.heading')}
          </h2>
          {!archived && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={startingConfidence}
              onClick={async () => {
                setStartingConfidence(true);
                setError(undefined);
                try {
                  const created = await api<{ id: string }>('POST', '/api/confidence-votes', {
                    name: sprint.name,
                    teamId: sprint.teamId,
                    sprintId: sprint.id,
                  });
                  navigate(`/confidence-votes/${created.id}`);
                } catch (failure) {
                  setError((failure as Error).message);
                  setStartingConfidence(false);
                }
              }}
            >
              <Plus className="size-3.5" aria-hidden />
              {t('confidence.start')}
            </Button>
          )}
        </div>

        {sprint.confidenceVotes.length === 0 ? (
          <p className="rounded-lg border bg-panel p-4 text-sm text-fg-muted">{t('confidence.empty')}</p>
        ) : (
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {sprint.confidenceVotes.map((cv) => (
              <li key={cv.id} className="flex flex-wrap items-center justify-between gap-2 p-3.5 text-sm">
                <Link
                  to={`/confidence-votes/${cv.id}`}
                  className="font-medium text-fg hover:text-brand-text hover:underline"
                >
                  {cv.name}
                </Link>
                <div className="flex flex-wrap items-center gap-2">
                  {cv.revealed && cv.average !== null ? (
                    <Badge variant="secondary" className="figures">
                      {t('ceremonies.stats.confidenceAvg', { average: cv.average })}
                    </Badge>
                  ) : (
                    <Badge variant="outline">{t('ceremonies.stats.confidenceNotRevealed')}</Badge>
                  )}
                  {cv.revealed && cv.concernCount > 0 && (
                    <Badge variant="destructive" className="figures">
                      {t('ceremonies.stats.confidenceConcerns', { count: cv.concernCount })}
                    </Badge>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Action items */}
      <section aria-labelledby="sprint-actions-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="sprint-actions-heading" className="text-lg font-semibold">
            {t('sprintActions.heading')}
          </h2>
          <Link
            to={sprint.teamId ? `/actions?team=${encodeURIComponent(sprint.teamId)}` : '/actions'}
            className="text-sm text-brand-text hover:underline"
          >
            {t('actions.allActions')}
          </Link>
        </div>

        {sprint.actionItems.length === 0 ? (
          <p className="rounded-lg border bg-panel p-4 text-sm text-fg-muted">{t('sprintActions.empty')}</p>
        ) : (
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {sprint.actionItems.map((item) => (
              <li key={`${item.kind}-${item.id}`} className="flex flex-wrap items-center justify-between gap-2 p-3.5 text-sm">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className={item.done || item.dropped ? 'line-through text-fg-muted' : 'font-medium text-fg'}>
                    {item.title}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-fg-muted">
                    <Link to={actionMeetingPath(item)} className="text-brand-text hover:underline">
                      {item.meetingName}
                    </Link>
                    {item.ownerName && <span>{item.ownerName}</span>}
                    {item.dueDate && <span>{t('sprintActions.due', { date: item.dueDate })}</span>}
                  </div>
                </div>
                <Badge
                  variant="secondary"
                  className={
                    item.dropped
                      ? 'border-transparent bg-raised text-fg-muted'
                      : item.done
                        ? 'border-transparent bg-success-soft text-success-text'
                        : 'border-transparent bg-brand-soft text-brand-text'
                  }
                >
                  {item.dropped
                    ? t('sprintActions.dropped')
                    : item.done
                      ? t('sprintActions.done')
                      : t('sprintActions.open')}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
