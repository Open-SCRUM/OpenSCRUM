import {
  MAX_SPRINT_REVIEW_FEEDBACK_LENGTH,
  MAX_SPRINT_REVIEW_GOAL_LENGTH,
  MAX_SPRINT_REVIEW_NOTES_LENGTH,
  SESSION_DELETED_CLOSE_CODE,
  SPRINT_GOAL_OUTCOMES,
  SPRINT_REVIEW_REACTIONS,
  trackerNames,
  type RetroSendTarget,
  type SprintGoalOutcome,
  type SprintIssue,
  type SprintListing,
  type SprintReviewFeedbackItem,
  type SprintReviewReaction,
  type SprintReviewState,
  type TrackerProvider,
  type TrackerSprint,
} from '@openscrum/shared';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  HelpCircle,
  ListChecks,
  ListPlus,
  MessageSquarePlus,
  PartyPopper,
  Send,
  ThumbsUp,
  Trash2,
  UserRound,
} from 'lucide-react';
import { useContext, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { GuestLeave, GuestLink, GuestMark } from '@/components/GuestLink';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useLiveSocket } from '@/lib/live-socket';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '../../api.ts';
import { initials, OrganisationContext } from '../../organisation.ts';
import { Button, ErrorMessage, InlineForm, PageTitle } from '../../ui.tsx';
import { ActionItemRow } from '../actions/ActionItemRow.tsx';
import { RemoveButton, SendAll, SendControls } from '../actions/Sending.tsx';
import { BackToMeeting, MeetingHeader, MeetingLoading } from '../meeting/MeetingHeader.tsx';
import { usePresenting } from '../meeting/presenting.ts';
import { Timer } from '../meeting/Timer.tsx';
import { ChooseDestination as ChooseActionDestination } from '../retrospectives/ChooseDestination.tsx';
import { ChooseDestination as ChooseTrackerDestination } from '../tracker/ChooseDestination.tsx';
import { SprintReviewSummary } from './SprintReviewSummary.tsx';

type TrackerChoice = { provider: TrackerProvider; name: string; projectName: string };

const reactionIcons: Record<SprintReviewReaction, typeof PartyPopper> = {
  celebrate: PartyPopper,
  'thumbs-up': ThumbsUp,
  question: HelpCircle,
  concern: AlertTriangle,
};

const outcomeStyle: Record<SprintGoalOutcome, string> = {
  met: 'border-transparent bg-success-soft text-success-text',
  'partially-met': 'border-transparent bg-warning-soft text-warning-text',
  missed: 'border-transparent bg-danger-soft text-danger-text',
};

function useSprintReview(id: string) {
  const { t } = useTranslation('sprint-reviews');
  const navigate = useNavigate();
  return useLiveSocket<SprintReviewState>(
    `/ws/sprint-reviews/${id}`,
    `/api/sprint-reviews/${id}`,
    (event) => {
      if (event.code !== SESSION_DELETED_CLOSE_CODE) return false;
      navigate('/sprint-reviews', { replace: true, state: { notice: t('deleted') } });
      return true;
    },
  );
}

/** Dialog for importing completed (or all) issues from a linked or selected sprint into the demo agenda. */
function ImportSprintIssuesDialog({
  review,
  base,
  onClose,
}: {
  review: SprintReviewState;
  base: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('sprint-reviews');
  const idPrefix = useId();
  const [trackers, setTrackers] = useState<TrackerChoice[]>([]);
  const [provider, setProvider] = useState<TrackerProvider | ''>(review.sprint?.provider ?? '');
  const [boardId, setBoardId] = useState(review.sprint?.boardId ?? '');
  const [listing, setListing] = useState<SprintListing>();
  const [sprintId, setSprintId] = useState(review.sprint?.sprintId ?? '');
  const [issues, setIssues] = useState<SprintIssue[]>();
  const [showIncomplete, setShowIncomplete] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string>();

  const existingExternalIds = new Set(
    review.items.filter((item) => item.source === provider && item.externalKey).map((item) => item.externalKey!),
  );

  // Load team trackers if the review belongs to a team.
  useEffect(() => {
    if (!review.teamId) return;
    api<TrackerChoice[]>('GET', `/api/sprint-reviews/trackers?team=${encodeURIComponent(review.teamId)}`).then(
      (found) => {
        setTrackers(found);
        if (!provider && found.length === 1) setProvider(found[0]!.provider);
      },
      () => setTrackers([]),
    );
  }, [review.teamId, provider]);

  // Load sprints when a tracker is chosen.
  useEffect(() => {
    if (!provider || !review.teamId) return;
    const params = new URLSearchParams({
      team: review.teamId,
      provider,
      ...(boardId ? { board: boardId } : {}),
    });
    api<SprintListing>('GET', `/api/sprint-reviews/sprints?${params}`).then(
      (found) => {
        setListing(found);
        if (found.kind === 'sprints' && !sprintId && found.sprints.length > 0) {
          setSprintId(found.sprints[0]!.id);
        }
      },
      (failure: Error) => setError(failure.message),
    );
  }, [provider, boardId, review.teamId, sprintId]);

  // Load issues for the selected sprint.
  useEffect(() => {
    if (!provider || !sprintId) {
      setIssues(undefined);
      return;
    }
    setLoading(true);
    setError(undefined);
    const params = new URLSearchParams({ provider, sprintId });
    api<SprintIssue[]>('GET', `/api/sprint-reviews/sprint-issues?${params}`).then(
      (found) => {
        setIssues(found);
        setSelected(new Set(found.filter((issue) => issue.completed).map((issue) => issue.id)));
        setLoading(false);
      },
      (failure: Error) => {
        setError(failure.message);
        setLoading(false);
      },
    );
  }, [provider, sprintId]);

  const visible = (issues ?? []).filter((issue) => showIncomplete || issue.completed);
  const chosenSprint: TrackerSprint | undefined =
    listing?.kind === 'sprints' ? listing.sprints.find((entry) => entry.id === sprintId) : undefined;

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleImport = async () => {
    if (!provider || selected.size === 0) return;
    setImporting(true);
    setError(undefined);
    try {
      // If a sprint was chosen and differs from the review's linked sprint, link it as well.
      if (chosenSprint && (review.sprint?.sprintId !== chosenSprint.id || review.sprint?.provider !== provider)) {
        await api('POST', `${base}/sprint`, {
          sprint: {
            provider,
            sprintId: chosenSprint.id,
            boardId: listing?.kind === 'sprints' ? listing.boardId : null,
            sprintName: chosenSprint.name,
          },
        });
      }
      await api('POST', `${base}/items/import`, { provider, ids: [...selected] });
      onClose();
    } catch (failure) {
      setError((failure as Error).message);
      setImporting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('import.title')}</DialogTitle>
          <DialogDescription>{t('import.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {!review.teamId && !review.sprint ? (
            <p className="text-sm text-muted-foreground">{t('import.needsTeam')}</p>
          ) : trackers.length === 0 && !review.sprint ? (
            <p className="text-sm text-muted-foreground">{t('import.noTrackers')}</p>
          ) : (
            <>
              {trackers.length > 0 && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor={`${idPrefix}-provider`}>{t('list.trackerLabel')}</Label>
                    <NativeSelect
                      id={`${idPrefix}-provider`}
                      value={provider}
                      onChange={(event) => {
                        setProvider(event.target.value as TrackerProvider | '');
                        setBoardId('');
                        setSprintId('');
                      }}
                    >
                      <NativeSelectOption value="">{t('import.chooseTracker')}</NativeSelectOption>
                      {trackers.map((entry) => (
                        <NativeSelectOption key={entry.provider} value={entry.provider}>
                          {entry.name} ({entry.projectName})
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
                  {listing?.kind === 'sprints' && (
                    <div className="space-y-1.5">
                      <Label htmlFor={`${idPrefix}-sprint`}>{t('list.sprintLabel')}</Label>
                      <NativeSelect
                        id={`${idPrefix}-sprint`}
                        value={sprintId}
                        onChange={(event) => setSprintId(event.target.value)}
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
                </div>
              )}

              {loading && <p className="text-sm text-muted-foreground">{t('import.loading')}</p>}

              {!loading && issues && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={showIncomplete}
                        onCheckedChange={(checked) => setShowIncomplete(checked === true)}
                      />
                      {t('import.showIncomplete')}
                    </label>
                    <span className="text-xs text-muted-foreground">
                      {t('import.selectedCount', { count: selected.size })}
                    </span>
                  </div>

                  {visible.length === 0 ? (
                    <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                      {t('import.noCompleted')}
                    </p>
                  ) : (
                    <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border">
                      {visible.map((issue) => {
                        const alreadyImported = existingExternalIds.has(issue.key);
                        return (
                          <li key={issue.id} className="flex items-start gap-3 px-3 py-2.5">
                            <Checkbox
                              className="mt-0.5"
                              checked={selected.has(issue.id)}
                              disabled={alreadyImported}
                              aria-label={issue.title}
                              onCheckedChange={() => toggle(issue.id)}
                            />
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium wrap-anywhere">{issue.title}</p>
                              <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                <span className="font-semibold">{issue.key}</span>
                                {issue.status && <span>{issue.status}</span>}
                                {alreadyImported && <Badge variant="secondary">{t('import.alreadyAdded')}</Badge>}
                              </p>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </>
          )}

          <ErrorMessage>{error}</ErrorMessage>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button disabled={importing || selected.size === 0 || !provider} onClick={handleImport}>
            {importing ? t('import.importing') : t('import.submit', { count: selected.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A live Sprint review meeting: demo completed stories, reorder the agenda,
 * assign presenters, timebox demos with the shared timer, capture live
 * stakeholder reactions & feedback (including guests), promote follow-ups to
 * team action items or tracker issues, record the sprint goal outcome, and export.
 */
export function SprintReview({ onLeave }: { onLeave?: (name: string) => void } = {}) {
  const { t } = useTranslation('sprint-reviews');
  const id = useParams().id!;
  const organisation = useContext(OrganisationContext);
  const { state, connected } = useSprintReview(id);
  const presenting = usePresenting();
  const [showSummary, setShowSummary] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [error, setError] = useState<string>();
  const [feedbackDraft, setFeedbackDraft] = useState('');
  const [postingFeedback, setPostingFeedback] = useState(false);
  const [promoteIssueFeedback, setPromoteIssueFeedback] = useState<SprintReviewFeedbackItem>();
  const [actionDestination, setActionDestination] = useState<{
    target: RetroSendTarget;
    after: () => Promise<void>;
  }>();
  // Sprint goal form drafts (undefined while untouched so live updates flow in)
  const [goalDraft, setGoalDraft] = useState<string>();
  const [notesDraft, setNotesDraft] = useState<string>();
  const goalId = useId();
  const presenterSelectId = useId();

  const base = `/api/sprint-reviews/${id}`;

  const send = async (method: 'POST' | 'DELETE', path: string, body?: object) => {
    const failure = await errorMessage(api(method, `${base}/${path}`, body));
    setError(failure);
    return !failure;
  };

  if (state === undefined) return <MeetingLoading />;
  if (state === null) {
    return (
      <div className="space-y-4">
        <PageTitle title={t('notFound')} />
        <h1 className="text-2xl font-semibold">{t('notFound')}</h1>
        <p className="text-muted-foreground">{t('notFoundDescription')}</p>
        {!onLeave && (
          <Link to="/sprint-reviews" className="text-sm text-brand-text underline underline-offset-4">
            {t('list.all')}
          </Link>
        )}
      </div>
    );
  }

  const guest = state.viewerIsGuest;
  const readOnly = state.archived;
  const canHost = !readOnly && !guest && state.canFacilitate;
  const guestIds = new Set(state.guestIds);
  const viewerId = state.guestId ?? organisation?.user.id ?? '';
  const myName =
    state.participants.find((person) => person.userId === viewerId)?.name ??
    organisation?.user.name ??
    '';

  const current = state.items.find((item) => item.id === state.currentItemId) ?? state.items[0] ?? null;
  const currentFeedback = current ? state.feedback.filter((entry) => entry.itemId === current.id) : [];
  const demoedCount = state.items.filter((item) => item.demoed).length;

  const submitFeedback = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!current || !feedbackDraft.trim()) return;
    setPostingFeedback(true);
    const ok = await send('POST', `items/${current.id}/feedback`, { text: feedbackDraft.trim() });
    setPostingFeedback(false);
    if (ok) setFeedbackDraft('');
  };

  const sendActionToTracker = async (provider: TrackerProvider, actionId?: string) => {
    const target = state.sendTo.find((entry) => entry.provider === provider);
    if (!target) return;
    const run = async () => {
      await send('POST', actionId ? `actions/${actionId}/send` : 'actions/send', { provider });
    };
    if (!target.destination) {
      setActionDestination({ target, after: run });
      return;
    }
    await run();
  };

  const saveGoal = async (nextOutcome: SprintGoalOutcome | null = state.goalOutcome) => {
    const ok = await send('POST', 'goal', {
      sprintGoal: goalDraft ?? state.sprintGoal,
      goalOutcome: nextOutcome,
      goalNotes: notesDraft ?? state.goalNotes,
    });
    if (ok) {
      setGoalDraft(undefined);
      setNotesDraft(undefined);
    }
  };

  return (
    <div
      data-meeting="sprint-review"
      data-layout={presenting ? 'wide' : undefined}
      className={cn(presenting && 'mx-auto max-w-7xl')}
    >
      <MeetingHeader
        type="sprint-review"
        meeting={state}
        basePath={base}
        noun={t('noun')}
        deleteDescription={t('deleteDescription')}
        list={{ path: '/sprint-reviews', label: t('list.all') }}
        status={!readOnly && !presenting && <Timer kind="sprint-review" id={id} canControl={state.canFacilitate} />}
        host={
          readOnly || guest
            ? undefined
            : {
                meeting: { ...state, participants: state.participants.filter((person) => !guestIds.has(person.userId)) },
                userId: viewerId,
              }
        }
        summary={
          !guest
            ? {
                shown: showSummary,
                onToggle: () => setShowSummary(!showSummary),
                label: showSummary ? t('summary.back') : t('summary.title'),
                icon: ListChecks,
              }
            : undefined
        }
        share={
          guest
            ? undefined
            : {
                path: `/sprint-reviews/${id}`,
                extra: state.canManageGuests && state.guestLinksAllowed && (
                  <GuestLink
                    basePath={base}
                    state={state}
                    description={t('guests.description')}
                    kept={t('guests.kept')}
                  />
                ),
              }
        }
        hideMenu={guest}
        actions={onLeave && <GuestLeave name={myName} onLeave={() => onLeave(state.name)} />}
      />

      {/* Participants & notices */}
      <div className="mb-6 space-y-3 empty:hidden">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ul className="flex flex-wrap gap-2" aria-label={t('peopleHere')}>
            {state.participants.map((person) => (
              <li
                key={person.userId}
                title={person.name}
                className="flex items-center gap-1.5 rounded-full border border-hairline py-1 pr-2.5 pl-1 text-sm"
              >
                <span
                  aria-hidden
                  className="grid size-6 place-items-center rounded-full bg-raised text-xs font-semibold text-fg"
                >
                  {initials(person.name)}
                </span>
                <span className="max-w-36 truncate">{person.name}</span>
                {guestIds.has(person.userId) && <GuestMark />}
              </li>
            ))}
          </ul>
          {state.sprint && (
            <Badge variant="secondary">
              {t('linkedSprint', { tracker: trackerNames[state.sprint.provider], sprint: state.sprint.name })}
            </Badge>
          )}
        </div>

        {readOnly && (
          <Alert role="status">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              {t('archivedNotice')}
              {!guest && (
                <Button size="sm" variant="outline" onClick={() => send('POST', 'restore')}>
                  {t('restore')}
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
        {!connected && (
          <Alert role="status">
            <AlertDescription>{t('connectionLost')}</AlertDescription>
          </Alert>
        )}
        <ErrorMessage>{error}</ErrorMessage>
      </div>

      {showSummary ? (
        <>
          <BackToMeeting label={t('summary.back')} onClick={() => setShowSummary(false)} />
          <SprintReviewSummary
            id={id}
            version={JSON.stringify([
              state.sprintGoal,
              state.goalOutcome,
              state.goalNotes,
              state.items,
              state.feedback,
              state.actionItems,
            ])}
          />
        </>
      ) : (
        <div className="space-y-10">
          {/* Main live demo grid: agenda on left, active stage + feedback on right */}
          <div
            className={cn(
              'grid items-start gap-8',
              !presenting && 'lg:grid-cols-[20rem_minmax(0,1fr)]',
            )}
          >
            {/* Demo agenda sidebar */}
            {!presenting && (
              <aside aria-labelledby="agenda-heading" className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 id="agenda-heading" className="font-semibold">
                      {t('agenda.heading')}
                    </h2>
                    {state.items.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        {t('agenda.progress', { demoed: demoedCount, total: state.items.length })}
                      </p>
                    )}
                  </div>
                  {canHost && (
                    <Button size="sm" variant="outline" onClick={() => setShowImport(true)}>
                      <Download className="size-3.5" aria-hidden />
                      {t('import.button')}
                    </Button>
                  )}
                </div>

                {state.items.length === 0 ? (
                  <p className="rounded-lg border border-dashed p-5 text-center text-sm text-muted-foreground">
                    {t('agenda.empty')}
                  </p>
                ) : (
                  <ul className="divide-y overflow-hidden rounded-lg border bg-card">
                    {state.items.map((item, index) => {
                      const active = current?.id === item.id;
                      return (
                        <li
                          key={item.id}
                          className={cn(
                            'group flex items-start gap-2 p-3 transition-colors',
                            active && 'bg-meeting-soft/60',
                          )}
                        >
                          <button
                            type="button"
                            disabled={!canHost}
                            onClick={() => send('POST', 'current-item', { itemId: item.id })}
                            className={cn(
                              'min-w-0 flex-1 text-left',
                              canHost && 'cursor-pointer',
                            )}
                          >
                            <div className="flex items-start gap-2">
                              <CheckCircle2
                                aria-hidden
                                className={cn(
                                  'mt-0.5 size-4 shrink-0',
                                  item.demoed ? 'text-success-text' : 'text-muted-foreground/40',
                                )}
                              />
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <p className={cn('text-sm font-medium wrap-anywhere', active && 'text-meeting-text')}>
                                  {item.title}
                                </p>
                                <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                                  {item.externalKey && <span className="font-semibold">{item.externalKey}</span>}
                                  {item.presenter && <span>{item.presenter.name}</span>}
                                  {item.feedbackCount > 0 && (
                                    <span>{t('agenda.feedbackCount', { count: item.feedbackCount })}</span>
                                  )}
                                </p>
                              </div>
                            </div>
                          </button>

                          {canHost && (
                            <div className="flex shrink-0 items-center gap-0.5">
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                disabled={index === 0}
                                aria-label={t('agenda.moveUp', { title: item.title })}
                                onClick={() => send('POST', `items/${item.id}/move`, { direction: 'up' })}
                              >
                                <ArrowUp className="size-3.5" />
                              </Button>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                disabled={index === state.items.length - 1}
                                aria-label={t('agenda.moveDown', { title: item.title })}
                                onClick={() => send('POST', `items/${item.id}/move`, { direction: 'down' })}
                              >
                                <ArrowDown className="size-3.5" />
                              </Button>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={t('agenda.remove', { title: item.title })}
                                onClick={() => send('DELETE', `items/${item.id}`)}
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                {canHost && (
                  <InlineForm
                    label={t('agenda.addLabel')}
                    placeholder={t('agenda.addPlaceholder')}
                    submitLabel={t('agenda.add')}
                    action={async (title) => {
                      const failure = await errorMessage(api('POST', `${base}/items`, { title }));
                      return failure;
                    }}
                  />
                )}
              </aside>
            )}

            {/* Active demo stage */}
            <section
              aria-labelledby="current-demo-heading"
              className={cn(!presenting && 'rounded-xl border bg-card p-6 sm:p-7')}
            >
              {presenting && !readOnly && (
                <div className="mb-6 flex min-h-14 justify-end">
                  <Timer kind="sprint-review" id={id} canControl={state.canFacilitate} size="large" />
                </div>
              )}

              {!current ? (
                <div className="space-y-4 py-8 text-center">
                  <h2 id="current-demo-heading" className="text-lg font-semibold">
                    {t('stage.emptyTitle')}
                  </h2>
                  <p className="text-sm text-muted-foreground">{t('stage.emptyDescription')}</p>
                  {canHost && (
                    <Button variant="outline" onClick={() => setShowImport(true)}>
                      <Download className="size-4" aria-hidden />
                      {t('import.button')}
                    </Button>
                  )}
                </div>
              ) : (
                <div className="space-y-6">
                  {/* Header & controls */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          {current.externalKey &&
                            (current.externalUrl ? (
                              <a
                                href={current.externalUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-semibold text-brand-text underline underline-offset-2"
                              >
                                {current.externalKey}
                                <ExternalLink className="size-3" aria-hidden />
                              </a>
                            ) : (
                              <Badge variant="secondary">{current.externalKey}</Badge>
                            ))}
                          {current.status && <Badge variant="outline">{current.status}</Badge>}
                          {current.demoed && (
                            <Badge variant="secondary" className="bg-success-soft text-success-text">
                              {t('agenda.demoed')}
                            </Badge>
                          )}
                        </div>
                        <h2
                          id="current-demo-heading"
                          className={cn(
                            'font-semibold text-balance wrap-anywhere',
                            presenting ? 'text-4xl leading-tight' : 'text-xl',
                          )}
                        >
                          {current.title}
                        </h2>
                      </div>

                      {canHost && (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            size="sm"
                            variant={current.demoed ? 'secondary' : 'outline'}
                            onClick={() =>
                              send('POST', `items/${current.id}/demoed`, { demoed: !current.demoed })
                            }
                          >
                            <Check className="size-4" aria-hidden />
                            {current.demoed ? t('stage.markedDemoed') : t('stage.markDemoed')}
                          </Button>
                          {state.items.length > 1 && (
                            <Button size="sm" onClick={() => send('POST', 'next-item')}>
                              {t('stage.nextItem')}
                              <ArrowRight className="size-4" aria-hidden />
                            </Button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Presenter assignment */}
                    <div className="flex flex-wrap items-center gap-3 text-sm">
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <UserRound className="size-4" aria-hidden />
                        <Label htmlFor={presenterSelectId}>{t('stage.presenter')}</Label>
                      </span>
                      {canHost && !presenting ? (
                        <NativeSelect
                          id={presenterSelectId}
                          className="w-52"
                          value={current.presenter?.userId ?? ''}
                          onChange={(event) =>
                            send('POST', `items/${current.id}/presenter`, {
                              presenterId: event.target.value || null,
                            })
                          }
                        >
                          <NativeSelectOption value="">{t('stage.unassigned')}</NativeSelectOption>
                          {state.presenters.map((person) => (
                            <NativeSelectOption key={person.userId} value={person.userId}>
                              {person.name}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      ) : (
                        <span className="font-medium">
                          {current.presenter ? current.presenter.name : t('stage.unassigned')}
                        </span>
                      )}
                    </div>

                    {current.description && (
                      <p className="rounded-lg bg-raised/60 p-3.5 text-sm whitespace-pre-wrap wrap-anywhere">
                        {current.description}
                      </p>
                    )}
                  </div>

                  {/* Stakeholder & team reactions */}
                  <div className="space-y-2 border-t border-hairline pt-4">
                    <p className="text-xs font-medium text-muted-foreground">{t('reactions.heading')}</p>
                    <div className="flex flex-wrap gap-2">
                      {current.reactions.map(({ reaction, count, reacted }) => {
                        const Icon = reactionIcons[reaction];
                        return (
                          <Button
                            key={reaction}
                            type="button"
                            size="sm"
                            variant={reacted ? 'default' : 'outline'}
                            disabled={readOnly}
                            aria-pressed={reacted}
                            onClick={() => send('POST', `items/${current.id}/reactions`, { reaction })}
                            className="gap-1.5"
                          >
                            <Icon className="size-3.5" aria-hidden />
                            <span>{t(`reactions.${reaction}`)}</span>
                            {count > 0 && <span className="figures text-xs opacity-80">{count}</span>}
                          </Button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Stakeholder feedback */}
                  <div className="space-y-4 border-t border-hairline pt-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-semibold">{t('feedback.heading')}</h3>
                      <span className="text-xs text-muted-foreground">
                        {t('agenda.feedbackCount', { count: currentFeedback.length })}
                      </span>
                    </div>

                    {!readOnly && (
                      <form onSubmit={submitFeedback} className="space-y-2">
                        <Label htmlFor="sprint-review-feedback-input" className="sr-only">
                          {t('feedback.placeholder')}
                        </Label>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <Input
                            id="sprint-review-feedback-input"
                            placeholder={t('feedback.placeholder')}
                            maxLength={MAX_SPRINT_REVIEW_FEEDBACK_LENGTH}
                            value={feedbackDraft}
                            onChange={(event) => setFeedbackDraft(event.target.value)}
                            className="flex-1"
                          />
                          <Button type="submit" size="sm" disabled={postingFeedback || !feedbackDraft.trim()}>
                            <MessageSquarePlus className="size-4" aria-hidden />
                            {t('feedback.post')}
                          </Button>
                        </div>
                      </form>
                    )}

                    {currentFeedback.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{t('feedback.empty')}</p>
                    ) : (
                      <ul className="space-y-2.5">
                        {currentFeedback.map((entry) => (
                          <li key={entry.id} className="space-y-2 rounded-lg border border-hairline bg-ground/60 p-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1 space-y-1">
                                <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                  <span className="font-medium text-fg">{entry.authorName}</span>
                                  {entry.isGuest && <GuestMark />}
                                </p>
                                <p className="text-sm whitespace-pre-wrap wrap-anywhere">{entry.text}</p>
                              </div>
                              {entry.canDelete && (
                                <Button
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={t('feedback.delete')}
                                  onClick={() => send('DELETE', `feedback/${entry.id}`)}
                                >
                                  <Trash2 className="size-3.5" />
                                </Button>
                              )}
                            </div>

                            {!guest && !readOnly && (
                              <div className="flex flex-wrap items-center gap-2">
                                {entry.actionId ? (
                                  <Badge variant="secondary">{t('feedback.addedToActions')}</Badge>
                                ) : (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => send('POST', `feedback/${entry.id}/promote-action`, {})}
                                  >
                                    <ListPlus className="size-3.5" aria-hidden />
                                    {t('feedback.promoteAction')}
                                  </Button>
                                )}

                                {entry.sent ? (
                                  <a
                                    href={entry.sent.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-xs font-medium text-brand-text underline underline-offset-2"
                                  >
                                    {t('feedback.createdInTracker', {
                                      tracker: trackerNames[entry.sent.provider],
                                      key: entry.sent.key,
                                    })}
                                    <ExternalLink className="size-3" aria-hidden />
                                  </a>
                                ) : (
                                  state.sendTo.length > 0 && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => setPromoteIssueFeedback(entry)}
                                    >
                                      <Send className="size-3.5" aria-hidden />
                                      {t('feedback.createIssue')}
                                    </Button>
                                  )
                                )}
                              </div>
                            )}

                            {entry.sendError && <ErrorMessage>{entry.sendError}</ErrorMessage>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Sprint goal outcome & Action items (hidden in presenter view) */}
          {!presenting && (
            <div className="grid gap-8 lg:grid-cols-2">
              {/* Sprint goal outcome */}
              <section aria-labelledby="goal-outcome-heading" className="space-y-4 rounded-xl border bg-card p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 id="goal-outcome-heading" className="font-semibold">
                    {t('goal.heading')}
                  </h2>
                  {state.goalOutcome && (
                    <Badge variant="secondary" className={outcomeStyle[state.goalOutcome]}>
                      {t(`goal.outcomes.${state.goalOutcome}`)}
                    </Badge>
                  )}
                </div>

                {canHost ? (
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <Label htmlFor={`${goalId}-text`}>{t('goal.goalLabel')}</Label>
                      <Input
                        id={`${goalId}-text`}
                        placeholder={t('list.goalPlaceholder')}
                        maxLength={MAX_SPRINT_REVIEW_GOAL_LENGTH}
                        value={goalDraft ?? state.sprintGoal}
                        onChange={(event) => setGoalDraft(event.target.value)}
                        onBlur={() => {
                          if (goalDraft !== undefined && goalDraft !== state.sprintGoal) void saveGoal();
                        }}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <span className="text-sm font-medium">{t('goal.outcomeLabel')}</span>
                      <div className="flex flex-wrap gap-2">
                        {SPRINT_GOAL_OUTCOMES.map((outcome) => {
                          const active = state.goalOutcome === outcome;
                          return (
                            <Button
                              key={outcome}
                              type="button"
                              size="sm"
                              variant={active ? 'default' : 'outline'}
                              aria-pressed={active}
                              onClick={() => void saveGoal(active ? null : outcome)}
                            >
                              {t(`goal.outcomes.${outcome}`)}
                            </Button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor={`${goalId}-notes`}>{t('goal.notesLabel')}</Label>
                      <Textarea
                        id={`${goalId}-notes`}
                        placeholder={t('goal.notesPlaceholder')}
                        maxLength={MAX_SPRINT_REVIEW_NOTES_LENGTH}
                        className="min-h-24"
                        value={notesDraft ?? state.goalNotes}
                        onChange={(event) => setNotesDraft(event.target.value)}
                        onBlur={() => {
                          if (notesDraft !== undefined && notesDraft !== state.goalNotes) void saveGoal();
                        }}
                      />
                      {(goalDraft !== undefined || notesDraft !== undefined) && (
                        <Button size="sm" onClick={() => void saveGoal()}>
                          {t('goal.save')}
                        </Button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2 text-sm">
                    {state.sprintGoal ? (
                      <p className="font-medium wrap-anywhere">{state.sprintGoal}</p>
                    ) : (
                      <p className="text-muted-foreground">{t('goal.noGoal')}</p>
                    )}
                    {!state.goalOutcome && <p className="text-muted-foreground">{t('goal.notRecorded')}</p>}
                    {state.goalNotes && (
                      <p className="whitespace-pre-wrap text-muted-foreground wrap-anywhere">{state.goalNotes}</p>
                    )}
                  </div>
                )}
              </section>

              {/* Team action items */}
              <section aria-labelledby="review-actions-heading" className="space-y-4 rounded-xl border bg-card p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 id="review-actions-heading" className="font-semibold">
                    {t('actions.heading')}
                  </h2>
                  {!guest && (
                    <Link to="/actions" className="text-xs text-muted-foreground underline-offset-2 hover:underline">
                      {t('actions.viewAll')}
                    </Link>
                  )}
                </div>

                {!guest && !readOnly && (
                  <InlineForm
                    label={t('actions.addLabel')}
                    placeholder={t('actions.addPlaceholder')}
                    submitLabel={t('actions.add')}
                    action={async (title) => errorMessage(api('POST', `${base}/actions`, { title }))}
                  />
                )}

                {!guest && !readOnly && (
                  <SendAll
                    sendTo={state.sendTo}
                    items={state.actionItems}
                    onSendAll={(provider) => void sendActionToTracker(provider)}
                    onChangeDestination={(provider) => {
                      const target = state.sendTo.find((entry) => entry.provider === provider);
                      if (target) setActionDestination({ target, after: async () => undefined });
                    }}
                  />
                )}

                {state.actionItems.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('actions.empty')}</p>
                ) : (
                  <ul className="divide-y overflow-hidden rounded-lg border">
                    {state.actionItems.map((item) => (
                      <ActionItemRow
                        key={item.id}
                        item={item}
                        owners={state.actionOwners}
                        canChange={!guest && !readOnly}
                        onError={setError}
                      >
                        {!guest && !readOnly && (
                          <>
                            <SendControls
                              item={item}
                              sendTo={state.sendTo}
                              onSend={(provider) => void sendActionToTracker(provider, item.id)}
                            />
                            <RemoveButton
                              title={item.title}
                              onRemove={() => void send('DELETE', `actions/${item.id}`)}
                            />
                          </>
                        )}
                      </ActionItemRow>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}
        </div>
      )}

      {showImport && (
        <ImportSprintIssuesDialog review={state} base={base} onClose={() => setShowImport(false)} />
      )}

      {promoteIssueFeedback && state.sendTo.length > 0 && (
        <ChooseTrackerDestination
          targets={state.sendTo}
          title={(tracker) => t('feedback.createIssueTitle', { tracker })}
          description={t('feedback.createIssueDescription', { text: promoteIssueFeedback.text })}
          submitLabel={t('feedback.createIssueSubmit')}
          onClose={() => setPromoteIssueFeedback(undefined)}
          onSubmit={async ({ provider, projectId, issueTypeId }) => {
            const failure = await errorMessage(
              api('POST', `${base}/feedback/${promoteIssueFeedback.id}/create-issue`, {
                provider,
                projectId,
                ...(issueTypeId ? { issueTypeId } : {}),
              }),
            );
            if (!failure) setPromoteIssueFeedback(undefined);
            return failure;
          }}
        />
      )}

      {actionDestination && (
        <ChooseActionDestination
          target={actionDestination.target}
          base={base}
          onClose={() => setActionDestination(undefined)}
          onChosen={() => {
            const after = actionDestination.after;
            setActionDestination(undefined);
            void after();
          }}
        />
      )}
    </div>
  );
}
