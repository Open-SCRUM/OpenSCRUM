import {
  isLowUnderstanding,
  MAX_REFINEMENT_NOTES_LENGTH,
  MAX_SPLIT_STORIES,
  REFINEMENT_OUTCOMES,
  SESSION_DELETED_CLOSE_CODE,
  UNDERSTANDING_VALUES,
  trackerNames,
  type MeetingGuestState,
  type RefinementOutcome,
  type RefinementState,
  type RefinementStoryAsyncDetails,
  type StorySync,
  type Understanding,
} from '@openscrum/shared';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  FilePlus2,
  ListChecks,
  LoaderCircle,
  MessageSquareText,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import { Fragment, useContext, useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { GuestLeave, GuestLink, GuestMark } from '@/components/GuestLink';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useKeepFocus, useLiveSocket, useStoryAnnouncement } from '@/lib/live-socket';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '../../api.ts';
import { initials, OrganisationContext } from '../../organisation.ts';
import { Button, ConfirmButton, ErrorMessage, InlineForm, PageTitle } from '../../ui.tsx';
import { ImportStories } from '../ImportStories.tsx';
import { BackToMeeting, MeetingHeader, MeetingLoading } from '../meeting/MeetingHeader.tsx';
import { AsyncBanner } from '../retrospectives/AsyncMeeting.tsx';
import { usePresenting } from '../meeting/presenting.ts';
import { useReveal, useSettled } from '../meeting/reveal.ts';
import { cardShape, TurningCard } from '../meeting/stage/card.tsx';
import { ParticipantTiles } from '../meeting/stage/ParticipantTiles.tsx';
import { progressCount, StageProgress } from '../meeting/stage/StageProgress.tsx';
import { Verdict } from '../meeting/stage/Verdict.tsx';
import { Timer } from '../meeting/Timer.tsx';
import { understandingOf } from '../meeting/verdict.ts';
import { StoryDetails } from '../StoryDetails.tsx';
import { splitsToCreate } from '../tracker/story-sync.ts';
import { CreateInTracker, useTrackerList } from '../tracker/StoryTracker.tsx';
import { useStorySync } from '../tracker/useStorySync.ts';
import { RefinementSummary } from './RefinementSummary.tsx';

/**
 * Keeps the meeting's state up to date over a WebSocket, reconnecting if the
 * connection drops. `state` is undefined while loading and null if the meeting
 * cannot be opened. If someone deletes the meeting, goes back to the list of
 * meetings and says so.
 */
function useRefinement(id: string) {
  const { t } = useTranslation('refinement');
  const navigate = useNavigate();
  return useLiveSocket<RefinementState & MeetingGuestState>(
    `/ws/refinements/${id}`,
    `/api/refinements/${id}`,
    (event) => {
      if (event.code !== SESSION_DELETED_CLOSE_CODE) return false;
      navigate('/refinement', {
        replace: true,
        state: { notice: t('deleted') },
      });
      return true;
    },
  );
}

/** Thumbs up, sideways or down. */
function Thumb({ value, className }: { value: Understanding; className?: string }) {
  if (value === 'down') return <ThumbsDown aria-hidden className={className} />;
  return <ThumbsUp aria-hidden className={cn(value === 'sideways' && '-rotate-90', className)} />;
}

/**
 * The outcome's badge colours, so a glance down the list shows how far the
 * team has got: ready and needs work in their state's colour, a split in the
 * meeting's own, since it is neither.
 */
const outcomeStyle: Record<RefinementOutcome, string> = {
  ready: 'border-transparent bg-success-soft text-success-text',
  'needs-work': 'border-transparent bg-warning-soft text-warning-text',
  split: 'border-transparent bg-meeting-soft text-meeting-text',
};

type Story = RefinementState['stories'][number];

/** Where an answer sorts among revealed ones: understanding it first, then partly, then not yet, then no answer. */
const rankOf = (value: Understanding | null) =>
  value ? UNDERSTANDING_VALUES.indexOf(value) : UNDERSTANDING_VALUES.length;

/** Notes and decisions on the story. Shows what the team has saved until you start typing. */
function Notes({
  saved,
  onSave,
  readOnly,
  label,
  placeholder,
}: {
  saved: string;
  onSave: (notes: string) => Promise<void>;
  /** An archived meeting's notes can be read but not changed. */
  readOnly: boolean;
  label?: string;
  placeholder?: string;
}) {
  const { t } = useTranslation('refinement');
  // undefined while you have not changed anything, so changes from others show up.
  const [draft, setDraft] = useState<string>();
  const dirty = draft !== undefined && draft !== saved;

  const save = async () => {
    if (draft === undefined) return;
    if (dirty) await onSave(draft);
    setDraft(undefined);
  };

  if (readOnly) {
    return saved ? (
      <p className="text-sm whitespace-pre-wrap wrap-anywhere">{saved}</p>
    ) : (
      <p className="text-sm text-muted-foreground">{t('notes.none')}</p>
    );
  }

  return (
    <div className="space-y-2">
      <Textarea
        aria-label={label ?? t('notes.title')}
        placeholder={placeholder ?? t('notes.placeholder')}
        maxLength={MAX_REFINEMENT_NOTES_LENGTH}
        className="max-h-80 min-h-24"
        value={draft ?? saved}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={save}
      />
      {dirty && (
        <Button size="sm" onClick={save}>
          {t('notes.save')}
        </Button>
      )}
    </div>
  );
}

/**
 * After pre-meeting async prep is revealed: lists stories prioritized by lowest
 * understanding first, highlighting those that need discussion in the live call.
 */
function AsyncPrepResults({
  state,
  facilitating,
  onDiscuss,
}: {
  state: RefinementState;
  facilitating: boolean;
  onDiscuss: (storyId: string) => void;
}) {
  const { t } = useTranslation('refinement');
  const meeting = state.async!;
  const hasAny = state.stories.some(
    (story) => (meeting.results[story.id] ?? []).length > 0 || story.hasNotes,
  );
  if (!hasAny) return null;

  return (
    <section
      aria-labelledby="async-prep-results"
      className="mb-8 space-y-4 rounded-xl border bg-card p-5 sm:p-6"
    >
      <div className="space-y-1">
        <h2 id="async-prep-results" className="font-semibold">
          {t('async.resultsTitle')}
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">{t('async.resultsHint')}</p>
      </div>
      <ol className="divide-y rounded-lg border">
        {state.stories.map((story) => {
          const answers = meeting.results[story.id] ?? [];
          const values = answers.map((entry) => entry.value);
          const low = isLowUnderstanding(values);
          const summary = understandingOf(values);
          const summaryText =
            summary.answers === 0
              ? t('understand.noAnswers')
              : summary.agreed
                ? t('understand.everyone')
                : summary.counts
                    .map(({ value, count }) => t(`understand.count.${value}`, { count }))
                    .join(' · ');
          return (
            <li
              key={story.id}
              className={cn(
                'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5 text-sm',
                low && 'bg-warning-soft/40 shadow-[inset_3px_0_0_var(--color-warning-text)]',
              )}
            >
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <span className="min-w-0 font-medium wrap-anywhere">{story.title}</span>
                {low && (
                  <Badge
                    variant="outline"
                    className="gap-1 border-transparent bg-warning-soft text-warning-text"
                  >
                    <AlertTriangle aria-hidden className="size-3" />
                    {t('async.lowUnderstanding')}
                  </Badge>
                )}
                {story.hasNotes && (
                  <Badge variant="secondary" className="gap-1">
                    <MessageSquareText aria-hidden className="size-3" />
                    {t('async.hasNotes')}
                  </Badge>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-3">
                <span className="text-muted-foreground">{summaryText}</span>
                {facilitating && story.id !== state.currentStoryId && (
                  <Button variant="outline" size="sm" onClick={() => onDiscuss(story.id)}>
                    {t('async.discuss')}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/**
 * The ready / needs work / split choice, with the titles a split makes. With
 * `sync`, each new story shows its issue once one is created, and creating
 * those that have none is offered.
 */
function Outcome({
  story,
  outcome,
  splitTitles,
  canChange,
  onChange,
  base,
  sync,
  onSync,
}: {
  story: Story;
  outcome: RefinementOutcome | null;
  splitTitles: string[];
  /** Whether the viewer may record the outcome. Others are only shown it. */
  canChange: boolean;
  onChange: (outcome: RefinementOutcome | null, splitTitles?: string[]) => Promise<void>;
  /** The story's API address. */
  base: string;
  sync: StorySync | undefined;
  onSync: (sync: StorySync) => void;
}) {
  const { t } = useTranslation('refinement');
  const trackerList = useTrackerList();
  const [splitting, setSplitting] = useState(false);
  const [creating, setCreating] = useState(false);
  const toCreate = sync ? splitsToCreate(sync, splitTitles) : [];
  const canCreate = Boolean(sync?.canSend) && sync!.targets.length > 0 && toCreate.length > 0;
  const underway = sync?.splits.some((split) => split.creating) ?? false;

  return (
    <div className="space-y-3">
      {!canChange && (
        <p className="text-sm">
          {outcome ? (
            <Badge variant="outline" className={outcomeStyle[outcome]}>
              {t(`outcome.${outcome}`)}
            </Badge>
          ) : (
            <span className="text-muted-foreground">{t('outcome.notDecidedYet')}</span>
          )}
        </p>
      )}
      {canChange && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('outcome.label')}>
          {REFINEMENT_OUTCOMES.map((value) => (
            <Button
              key={value}
              variant={outcome === value ? 'default' : 'outline'}
              aria-pressed={outcome === value}
              onClick={() => {
                if (value === 'split') setSplitting(true);
                else {
                  setSplitting(false);
                  // Choosing the outcome it already has takes it back.
                  onChange(outcome === value ? null : value);
                }
              }}
            >
              {t(`outcome.${value}`)}
            </Button>
          ))}
        </div>
      )}
      {canChange && story.planned && (
        <p className="text-sm text-muted-foreground">
          {t('outcome.planned')}
        </p>
      )}
      {outcome === 'split' && !splitting && (
        <div className="space-y-1 text-sm">
          <p className="text-muted-foreground">{t('splitInto')}</p>
          <ul className="list-disc space-y-0.5 pl-5">
            {splitTitles.map((title) => {
              const issue = sync?.splits.find((split) => split.title === title);
              return (
                <li key={title} className="wrap-anywhere">
                  {title}
                  {issue?.externalKey && (
                    <>
                      {' · '}
                      {issue.externalUrl ? (
                        <a
                          className="font-semibold text-brand-text underline underline-offset-2"
                          href={issue.externalUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {issue.externalKey}
                        </a>
                      ) : (
                        <span className="font-semibold text-fg-muted">{issue.externalKey}</span>
                      )}
                    </>
                  )}
                  {issue?.creating && (
                    <LoaderCircle
                      role="img"
                      aria-label={t('tracker.splitCreating')}
                      className="ml-2 inline size-3.5 animate-spin text-fg-muted"
                    />
                  )}
                  {issue?.error && !issue.externalKey && (
                    <span role="alert" className="block text-danger-text">
                      {issue.error}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {canCreate && (
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2 mt-1"
              disabled={underway}
              onClick={() => setCreating(true)}
            >
              <FilePlus2 />
              {t('tracker.createSplits', {
                count: toCreate.length,
                tracker: trackerList(sync!.targets.map((target) => target.provider)),
              })}
            </Button>
          )}
        </div>
      )}
      {creating && sync && (
        <CreateInTracker
          path={`${base}/split-issues`}
          targets={sync.targets}
          title={(tracker) => t('tracker.createSplitsTitle', { tracker })}
          description={
            // The server links back only to an issue it has an address for.
            story.externalKey && story.externalUrl && story.source
              ? t('tracker.createSplitsLinked', { key: story.externalKey, tracker: trackerNames[story.source] })
              : t('tracker.createSplitsDescription')
          }
          submitLabel={t('tracker.createSplitsSubmit', { count: toCreate.length })}
          onClose={() => setCreating(false)}
          onSynced={(after) => {
            onSync(after);
            // Any that failed say why in the list.
            return undefined;
          }}
        />
      )}
      {canChange && splitting && (
        <form
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const titles = String(new FormData(event.currentTarget).get('titles') ?? '')
              .split('\n')
              .map((title) => title.trim())
              .filter(Boolean);
            if (titles.length === 0) return;
            await onChange('split', titles);
            setSplitting(false);
          }}
        >
          <Textarea
            name="titles"
            aria-label={t('outcome.splitLabel')}
            placeholder={t('outcome.splitPlaceholder', { count: MAX_SPLIT_STORIES })}
            defaultValue={splitTitles.join('\n')}
            className="min-h-24"
            required
            autoFocus
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm">
              {t('outcome.saveSplit')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setSplitting(false)}>
              {t('cancel', { ns: 'common' })}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

export function Refinement({
  onLeave,
}: {
  /** For a guest: leaves the meeting, which the guest's page then says. */
  onLeave?: (name: string) => void;
} = {}) {
  const { t, i18n } = useTranslation('refinement');
  const id = useParams().id!;
  const navigate = useNavigate();
  // A guest opens the meeting at /guest/refinement/:id, outside the app.
  const inGuestPage = useLocation().pathname.startsWith('/guest/');
  const organisation = useContext(OrganisationContext);
  const { state, connected } = useRefinement(id);
  const [error, setError] = useState<string>();
  const [planning, setPlanning] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  // On a shared screen: the story large, without the presenter's own answer.
  const presenting = usePresenting();
  useKeepFocus(state);

  // During async prep each person browses stories in their own order, starting
  // at the first story they have not checked yet.
  const asyncOpen = state?.async?.open === true;
  const [viewingId, setViewingId] = useState<string>();
  const viewedId = asyncOpen
    ? (state!.stories.find((story) => story.id === viewingId)?.id ??
      state!.async!.nextStoryId ??
      state!.stories[0]?.id)
    : undefined;
  const [viewedData, setViewedData] = useState<{
    storyId: string;
    data: RefinementStoryAsyncDetails;
  }>();
  useEffect(() => {
    if (!viewedId) return;
    let cancelled = false;
    api<RefinementStoryAsyncDetails>('GET', `/api/refinements/${id}/stories/${viewedId}/details`).then(
      (data) => {
        if (!cancelled) setViewedData({ storyId: viewedId, data });
      },
      () => {
        if (!cancelled) setViewedData(undefined);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id, viewedId, state]);

  // Anyone can reveal the answers, so the reveal can land while someone else
  // is mid-tap. Answers are locked once they are revealed, and Ask again,
  // which lands where they were, ignores taps until the reveal has settled.
  const currentStoryId = state?.currentStoryId;
  const revealed = state?.revealed ?? false;
  useEffect(() => setError(undefined), [currentStoryId, viewedId]);
  const announcement = useStoryAnnouncement(
    state !== undefined && state !== null && !asyncOpen,
    currentStoryId,
    state?.stories.find((story) => story.id === currentStoryId)?.title,
    t('nowDiscussing'),
  );
  // The reveal itself, when it happens with the page open: the answers turn
  // over, the verdict settles, and focus moves to it, as in planning.
  const revealRoot = useRef<HTMLDivElement>(null);
  const verdictHeading = useRef<HTMLHeadingElement>(null);
  const announceVerdict = useReveal(
    revealed,
    state ? (currentStoryId ?? null) : undefined,
    revealRoot,
    verdictHeading,
  );
  const settled = useSettled(revealed, currentStoryId);
  // Whether the current story's title is being fixed; a new story starts without.
  const [editingTitle, setEditingTitle] = useState(false);
  useEffect(() => setEditingTitle(false), [currentStoryId]);
  // Where the story being discussed stands with its tracker, fetched again
  // whenever anything that could be sent changes. Not on the shared screen,
  // nor in an archived meeting, where nothing can be sent, nor for a guest,
  // who sends nothing, nor during async prep.
  const currentStory = state?.stories.find((story) => story.id === currentStoryId);
  const [sync, setSync] = useStorySync(
    state && currentStoryId && !state.archived && !presenting && !state.viewerIsGuest && !asyncOpen
      ? `/api/refinements/${id}/stories/${currentStoryId}`
      : undefined,
    JSON.stringify([
      currentStory?.title,
      currentStory?.externalKey,
      currentStory?.outcome,
      state?.currentStoryDetails,
      state?.notes,
      state?.criteria,
      state?.splitTitles,
    ]),
  );

  if (state === undefined) return <MeetingLoading />;

  if (state === null) {
    return (
      <div className="mx-auto max-w-md space-y-4 py-16 text-center">
        <PageTitle title={t('unavailable.title')} />
        <h1 className="text-2xl font-semibold tracking-tight">{t('unavailable.title')}</h1>
        {inGuestPage ? (
          <p className="text-muted-foreground">{t('guests.gone', { ns: 'meeting' })}</p>
        ) : (
          <>
            <p className="text-muted-foreground">
              {t('unavailable.description')}
            </p>
            <Button asChild variant="outline">
              <Link to="/refinement">{t('unavailable.back')}</Link>
            </Button>
          </>
        )}
      </div>
    );
  }

  const base = `/api/refinements/${id}`;
  /** Sends an action to the server. The new state arrives over the WebSocket. */
  const send = async (method: 'POST' | 'DELETE', path: string, body?: object) => {
    setError(await errorMessage(api(method, `${base}/${path}`, body)));
  };

  // An archived meeting can be looked at but not changed until it is restored.
  const readOnly = state.archived;
  // A guest answers and writes the notes and criteria, and leaves the stories
  // themselves, their trackers and moving the meeting on to the members.
  const guest = state.viewerIsGuest;
  const storiesReadOnly = readOnly || guest;
  const guestIds = new Set(state.guestIds);
  // Who the viewer is in the meeting: a guest by their guest id, a member by their user id.
  const viewerId = state.guestId ?? organisation?.user.id ?? '';
  // In a facilitated meeting only the facilitator gets the controls that move
  // the meeting on; everyone else does not see them.
  const facilitating = !readOnly && state.canFacilitate;
  const current = state.stories.find((story) => story.id === state.currentStoryId);
  const viewed = asyncOpen ? state.stories.find((story) => story.id === viewedId) : undefined;
  const viewedIndex = viewed ? state.stories.findIndex((story) => story.id === viewed.id) : -1;
  const previousViewed = viewedIndex > 0 ? state.stories[viewedIndex - 1] : undefined;
  const nextViewed =
    viewedIndex >= 0 && viewedIndex < state.stories.length - 1
      ? state.stories[viewedIndex + 1]
      : undefined;
  const activeViewedData = viewed && viewedData?.storyId === viewed.id ? viewedData.data : undefined;
  const asyncRevealed = Boolean(state.async && !state.async.open);
  const answerOf = (userId: string) => state.understanding.find((answer) => answer.userId === userId);
  const myAnswer = answerOf(viewerId)?.value;
  const myName = state.participants.find((person) => person.userId === viewerId)?.name;
  // Everyone here now, plus anyone who answered and then left.
  const people = [
    ...state.participants,
    ...state.understanding.filter(
      (answer) => !state.participants.some((person) => person.userId === answer.userId),
    ),
  ];
  const toAnswer = Math.max(people.length, state.understanding.length);

  /** What the revealed answers come to, said as the verdict's heading and the line under it. */
  const understood = state.revealed
    ? understandingOf(state.understanding.flatMap((answer) => answer.value ?? []))
    : null;
  const verdictSays = !understood
    ? []
    : understood.answers === 0
      ? [t('understand.noAnswers')]
      : understood.agreed
        ? [t('understand.everyone')]
        : understood.counts.map(({ value, count }) => t(`understand.count.${value}`, { count }));
  // After a split, who to hear from: those who only partly understand it, or not yet.
  const verdictWho = !understood?.split
    ? []
    : understood.counts
        .filter(({ value }) => value !== 'up')
        .map(({ value }) =>
          t(`understand.who.${value}`, {
            names: new Intl.ListFormat(i18n.resolvedLanguage, { style: 'long', type: 'conjunction' }).format(
              state.understanding.filter((answer) => answer.value === value).map((answer) => answer.name),
            ),
          }),
        );
  /** Parts of the verdict, such as "3 understand" and "1 partly", each kept on one line where it fits. */
  const parts = (texts: string[]) =>
    texts.map((text, index) => (
      <Fragment key={text}>
        {index > 0 && ' · '}
        <span className="inline-block">{text}</span>
      </Fragment>
    ));
  /** Each person's answer once revealed, from understanding it to not yet, then those who did not answer. */
  const revealedAnswers = [...people]
    .map((person) => ({ ...person, value: answerOf(person.userId)?.value ?? null }))
    .sort((a, b) => rankOf(a.value) - rankOf(b.value));

  const addStory = (
    <InlineForm
      label={t('stories.newLabel')}
      placeholder={t('stories.newPlaceholder')}
      submitLabel={t('add')}
      action={(title) => errorMessage(api('POST', `${base}/stories`, { title }))}
    />
  );

  const planReady = (
    <div className="space-y-2">
      <Button
        disabled={planning}
        onClick={async () => {
          setPlanning(true);
          try {
            const { sessionId } = await api<{ sessionId: string }>('POST', `${base}/plan`);
            navigate(`/planning/${sessionId}`);
          } catch (failure) {
            setError((failure as Error).message);
            setPlanning(false);
          }
        }}
      >
        <ListChecks />
        {t('plan.button', { count: state.readyToPlan })}
      </Button>
      <p className="text-sm text-muted-foreground">
        {t('plan.description')}
      </p>
    </div>
  );

  return (
    // Presenting takes the whole width of the screen.
    <div
      data-meeting="refinement"
      data-layout={presenting ? 'wide' : undefined}
      className={cn(presenting && 'mx-auto max-w-7xl')}
    >
      <MeetingHeader
        type="refinement"
        meeting={state}
        basePath={base}
        noun={t('noun')}
        deleteDescription={t('deleteDescription')}
        list={{ path: '/refinement', label: t('list.all') }}
        // Presenting, the timer is drawn large in the meeting instead. Not used while async prep is open.
        status={
          !readOnly && !presenting && !asyncOpen && (
            <Timer kind="refinement" id={id} canControl={state.canFacilitate} />
          )
        }
        host={
          readOnly || guest
            ? undefined
            : {
                // Guests are never handed the role, so they are not offered.
                meeting: { ...state, participants: state.participants.filter((person) => !guestIds.has(person.userId)) },
                userId: viewerId,
              }
        }
        summary={
          state.stories.length > 0 && !guest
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
                path: `/refinement/${id}`,
                extra: state.canManageGuests && state.guestLinksAllowed && !asyncOpen && (
                  <GuestLink basePath={base} state={state} description={t('guests.description')} kept={t('guests.kept')} />
                ),
              }
        }
        // A guest can only take part: there is nothing in the menu for them.
        hideMenu={guest}
        actions={onLeave && <GuestLeave name={myName} onLeave={() => onLeave(state.name)} />}
      />

      <div className="mb-8 space-y-4 empty:hidden">
        {state.async && (
          <AsyncBanner
            meeting={state.async}
            progress={(person) =>
              t('async.progress', { done: person.done, total: person.total ?? 0 })
            }
            onSwitch={() => send('POST', 'mode', { mode: 'live' })}
            switchLabel={t('async.startLive')}
            switchTitle={t('async.startLiveTitle')}
            switchDescription={t('async.switchDescription')}
          />
        )}

        {/* Who is here. With a story to discuss, its stage shows them instead, as tiles. */}
        {!asyncOpen && (showSummary || !current) && (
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
                <span className={cn(!presenting && 'max-w-36 truncate')}>{person.name}</span>
                {guestIds.has(person.userId) && <GuestMark />}
              </li>
            ))}
          </ul>
        )}

        {(!connected || error || readOnly) && (
          <div className="space-y-2">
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
        )}
      </div>

      {showSummary && state.stories.length > 0 ? (
        <>
        <BackToMeeting label={t('summary.back')} onClick={() => setShowSummary(false)} />
        <RefinementSummary
          id={id}
          // Anything the summary shows changes this, so it is fetched again.
          version={JSON.stringify([
            state.stories,
            state.currentStoryId,
            state.notes,
            state.criteria,
            state.splitTitles,
          ])}
        />
        </>
      ) : state.stories.length === 0 ? (
        // Nothing to discuss yet, so adding a story is the whole page.
        storiesReadOnly ? (
          <p className="text-muted-foreground">{t('noStories')}</p>
        ) : (
          <div className="max-w-md space-y-5">
            <p className="text-muted-foreground">{t('stories.addToStart')}</p>
            {addStory}
            <ImportStories importPath={`${base}/import`} />
          </div>
        )
      ) : (
        // The story being discussed leads; the list of stories supports it,
        // to its left on a wide screen, as planning's queue is, and after it
        // on a narrow one. Presenting, the story has the screen to itself.
        <>
        {asyncRevealed && !presenting && (
          <AsyncPrepResults
            state={state}
            facilitating={facilitating}
            onDiscuss={(storyId) => send('POST', 'current-story', { storyId })}
          />
        )}
        <div
          className={cn(
            'grid items-start gap-x-10 gap-y-12',
            !presenting && 'lg:grid-cols-[19rem_minmax(0,1fr)]',
          )}
        >
          {/* A panel where there is room for one; on a phone the story has the width. */}
          <section
            aria-labelledby="current-story"
            className={cn(!presenting && 'sm:rounded-xl sm:border sm:bg-card sm:p-7')}
          >
            {asyncOpen ? (
              !viewed ? (
                <p id="current-story" className="text-muted-foreground">
                  {t('stories.choose')}
                </p>
              ) : (
                <div className="space-y-8">
                  <div>
                    <h2
                      id="current-story"
                      className="text-xl font-semibold text-balance wrap-anywhere"
                    >
                      {viewed.title}
                    </h2>
                    {activeViewedData && (
                      <StoryDetails
                        key={viewed.id}
                        basePath={`${base}/stories/${viewed.id}`}
                        story={viewed}
                        details={activeViewedData.details}
                        readOnly
                      />
                    )}
                  </div>

                  {!readOnly && !guest && (
                    <section aria-labelledby="async-understand-heading" className="space-y-3">
                      <h3 id="async-understand-heading" className="font-semibold lg:text-xl">
                        {t('understand.title')}
                      </h3>
                      <p className="text-sm text-fg-muted">{t('async.secretHint')}</p>
                      <div
                        className="flex flex-wrap gap-2"
                        role="group"
                        aria-label={t('understand.yourAnswer')}
                      >
                        {UNDERSTANDING_VALUES.map((value) => {
                          const chosen = state.async!.myChecks[viewed.id] === value;
                          return (
                            <Button
                              key={value}
                              variant="outline"
                              size="lg"
                              className={cn(
                                'pointer-coarse:min-h-12',
                                chosen &&
                                  'border-meeting bg-meeting text-on-fill hover:bg-meeting hover:text-on-fill',
                              )}
                              aria-pressed={chosen}
                              onClick={() =>
                                send('POST', 'async/understanding', { storyId: viewed.id, value })
                              }
                            >
                              <Thumb value={value} className="size-4" />
                              {t(`understand.${value}`)}
                            </Button>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  <section
                    key={`async-notes-${viewed.id}`}
                    aria-labelledby="async-notes-heading"
                    className="space-y-3"
                  >
                    <h3 id="async-notes-heading" className="font-semibold">
                      {t('async.questionsTitle')}
                    </h3>
                    <Notes
                      readOnly={readOnly}
                      saved={activeViewedData?.notes ?? ''}
                      label={t('async.questionsTitle')}
                      placeholder={t('async.questionsPlaceholder')}
                      onSave={async (notes) =>
                        setError(
                          await errorMessage(
                            api('POST', `${base}/stories/${viewed.id}/notes`, { notes }),
                          ),
                        )
                      }
                    />
                  </section>

                  <section aria-labelledby="async-criteria-heading" className="space-y-3">
                    <h3 id="async-criteria-heading" className="font-semibold">
                      {t('criteria.title')}
                    </h3>
                    {activeViewedData && activeViewedData.criteria.length > 0 && (
                      <ul className="space-y-1">
                        {activeViewedData.criteria.map((criterion) => (
                          <li key={criterion.id} className="flex items-start gap-2">
                            <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 py-1.5 text-sm">
                              {readOnly ? (
                                <Check
                                  aria-hidden
                                  className={cn('mt-0.5 size-4 shrink-0', !criterion.done && 'invisible')}
                                />
                              ) : (
                                <Checkbox
                                  className="mt-0.5"
                                  checked={criterion.done}
                                  onCheckedChange={(done) =>
                                    send('POST', `criteria/${criterion.id}/done`, {
                                      done: done === true,
                                    })
                                  }
                                />
                              )}
                              <span
                                className={cn(
                                  'wrap-anywhere',
                                  criterion.done && 'text-muted-foreground line-through',
                                )}
                              >
                                {criterion.text}
                              </span>
                            </label>
                            {!readOnly && (
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t('criteria.remove', { text: criterion.text })}
                                onClick={() => send('DELETE', `criteria/${criterion.id}`)}
                              >
                                <X />
                              </Button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {!readOnly && (
                      <InlineForm
                        label={t('criteria.newLabel')}
                        placeholder={t('criteria.newPlaceholder')}
                        submitLabel={t('add')}
                        action={(text) =>
                          errorMessage(api('POST', `${base}/stories/${viewed.id}/criteria`, { text }))
                        }
                      />
                    )}
                  </section>

                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    {previousViewed && (
                      <Button variant="ghost" onClick={() => setViewingId(previousViewed.id)}>
                        <ArrowLeft />
                        {t('async.previous')}
                      </Button>
                    )}
                    {nextViewed && (
                      <Button
                        variant={state.async!.myChecks[viewed.id] ? 'default' : 'outline'}
                        onClick={() => setViewingId(nextViewed.id)}
                      >
                        {state.async!.myChecks[viewed.id] ? t('async.next') : t('async.skip')}
                        <ArrowRight />
                      </Button>
                    )}
                    {state.async!.mine?.finished && (
                      <p role="status" className="text-sm text-muted-foreground">
                        {t('async.allChecked')}
                      </p>
                    )}
                  </div>
                </div>
              )
            ) : (
            <>
            <p role="status" className="sr-only">
              {announcement}
            </p>
            <p role="status" className="sr-only">
              {announceVerdict && verdictSays.length > 0
                ? `${t('understand.revealed')} ${verdictSays.join(' · ')}.${verdictWho.length > 0 ? ` ${verdictWho.join(' · ')}.` : ''}`
                : ''}
            </p>
            {presenting && !readOnly && (
              <div className="mb-6 flex min-h-14 justify-end">
                <Timer kind="refinement" id={id} canControl={state.canFacilitate} size="large" />
              </div>
            )}
            {!current ? (
              <p id="current-story" className="text-muted-foreground">
                {t('stories.choose')}
              </p>
            ) : (
              <div className="space-y-8">
                <div>
                  <h2
                    id="current-story"
                    className={cn(
                      'font-semibold text-balance wrap-anywhere',
                      presenting ? 'text-5xl leading-tight' : 'text-xl',
                      editingTitle && !presenting && 'sr-only',
                    )}
                  >
                    {current.title}
                  </h2>
                  {editingTitle && !presenting && (
                    <form
                      className="flex flex-wrap items-center gap-2"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        const title = String(new FormData(event.currentTarget).get('title') ?? '');
                        const failure = await errorMessage(
                          api('POST', `${base}/stories/${current.id}/title`, { title }),
                        );
                        setError(failure);
                        if (!failure) setEditingTitle(false);
                      }}
                    >
                      <Input
                        name="title"
                        aria-label={t('tracker.storyTitle')}
                        defaultValue={current.title}
                        maxLength={200}
                        className="min-w-0 flex-1 basis-64"
                        required
                        autoFocus
                      />
                      <div className="flex gap-2">
                        <Button type="submit" size="sm">
                          {t('tracker.saveTitle')}
                        </Button>
                        <Button type="button" variant="ghost" size="sm" onClick={() => setEditingTitle(false)}>
                          {t('cancel', { ns: 'common' })}
                        </Button>
                      </div>
                    </form>
                  )}
                  {state.currentStoryDetails && (
                    // Keyed by story, so an edit or message left open does not
                    // carry over to the next story.
                    <StoryDetails
                      key={current.id}
                      basePath={`${base}/stories/${current.id}`}
                      story={current}
                      details={state.currentStoryDetails}
                      readOnly={storiesReadOnly || presenting}
                      sync={sync}
                      onSync={setSync}
                      extras={{ criteria: state.criteria, notes: state.notes }}
                      onEditTitle={guest ? undefined : () => setEditingTitle(true)}
                    />
                  )}
                </div>

                <section aria-labelledby="understand-heading" className="space-y-4">
                  <h3
                    id="understand-heading"
                    className={cn('font-semibold', presenting ? 'text-3xl' : 'lg:text-xl')}
                  >
                    {t('understand.title')}
                  </h3>
                  {readOnly && !state.revealed ? (
                    <p className="text-sm text-fg-muted">{t('understand.notRevealed')}</p>
                  ) : understood ? (
                    // Revealed: the verdict leads, with Ask again right under
                    // it, then each person's answer, from understanding it to
                    // not yet. They turn over as the reveal plays.
                    <div ref={revealRoot} className="space-y-8">
                      <Verdict
                        face={understood.least && <Thumb value={understood.least} className="size-[1em]" />}
                        tone={!understood.least ? 'none' : understood.split ? 'split' : 'answer'}
                        agreed={understood.agreed}
                        heading={<span>{parts(verdictSays)}</span>}
                        detail={verdictWho.length > 0 && parts(verdictWho)}
                        headingRef={verdictHeading}
                        presenting={presenting}
                      >
                        {!storiesReadOnly && (
                          <Button
                            variant="outline"
                            size="lg"
                            className={cn(presenting && 'h-12 px-6 text-base')}
                            aria-disabled={!settled}
                            onClick={() => settled && send('POST', 'reset')}
                          >
                            {t('understand.askAgain')}
                          </Button>
                        )}
                      </Verdict>
                      <ul
                        className={cn('flex flex-wrap gap-y-5', presenting ? 'gap-x-5' : 'gap-x-3')}
                        aria-label={t('understand.answers')}
                      >
                        {revealedAnswers.map((person) => (
                          <li
                            key={person.userId}
                            className={cn('space-y-2 text-center', presenting ? 'w-36' : 'w-20 sm:w-24')}
                          >
                            <TurningCard
                              turns={Boolean(person.value)}
                              className={cn('mx-auto', presenting ? 'size-32' : 'size-20 sm:size-24')}
                            >
                              <div
                                className={cn(
                                  cardShape,
                                  'size-full content-center gap-1.5 backface-hidden',
                                  person.value
                                    ? 'border-meeting bg-meeting-soft text-meeting-text'
                                    : 'border-dashed text-fg-muted',
                                )}
                              >
                                {person.value ? (
                                  <Thumb value={person.value} className={presenting ? 'size-12' : 'size-6 sm:size-7'} />
                                ) : (
                                  <span aria-hidden className={presenting ? 'text-4xl' : 'text-xl'}>
                                    –
                                  </span>
                                )}
                                <span aria-hidden className={presenting ? 'text-xl' : 'text-xs sm:text-sm'}>
                                  {person.value ? t(`understand.short.${person.value}`) : t('understand.noAnswer')}
                                </span>
                                <span className="sr-only">
                                  {person.value ? t(`understand.${person.value}`) : t('understand.noAnswer')}
                                </span>
                              </div>
                            </TurningCard>
                            <p className={cn('text-balance wrap-break-word', presenting ? 'text-lg' : 'text-xs sm:text-sm')}>
                              {person.name}
                            </p>
                            {guestIds.has(person.userId) && <GuestMark />}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <>
                      <p className={cn('text-fg-muted', presenting ? 'text-xl' : 'text-sm')}>{t('understand.secret')}</p>
                      {/* The presenter's own answer stays off the shared screen. */}
                      <div
                        hidden={presenting}
                        className="flex flex-wrap gap-2"
                        role="group"
                        aria-label={t('understand.yourAnswer')}
                      >
                        {UNDERSTANDING_VALUES.map((value) => (
                          <Button
                            key={value}
                            variant="outline"
                            size="lg"
                            className={cn(
                              'pointer-coarse:min-h-12',
                              myAnswer === value &&
                                'border-meeting bg-meeting text-on-fill hover:bg-meeting hover:text-on-fill',
                            )}
                            aria-pressed={myAnswer === value}
                            onClick={() => send('POST', 'understanding', { value })}
                          >
                            <Thumb value={value} className="size-4" />
                            {t(`understand.${value}`)}
                          </Button>
                        ))}
                      </div>
                      {/* Who has answered, never what: the answers stay secret until they are revealed. */}
                      <ParticipantTiles
                        people={people.map((person) => ({
                          userId: person.userId,
                          name: person.name,
                          done: Boolean(answerOf(person.userId)),
                          marks: guestIds.has(person.userId) && <GuestMark />,
                        }))}
                        you={viewerId}
                        presenting={presenting}
                        label={t('understand.whoAnswered')}
                        doneLabel={t('understand.answered')}
                        pendingLabel={t('understand.thinking')}
                        className={presenting ? 'pt-4' : 'pt-2'}
                      />
                      <StageProgress
                        done={state.understanding.length}
                        total={toAnswer}
                        presenting={presenting}
                        className={presenting ? 'max-w-2xl' : 'max-w-xl'}
                      >
                        <Trans
                          t={t}
                          i18nKey="understand.answeredOf"
                          count={state.understanding.length}
                          values={{ total: toAnswer }}
                          components={{ count: progressCount }}
                        />
                      </StageProgress>
                      {!guest && (
                        <div className="pt-2">
                          <Button
                            size="lg"
                            className={cn(presenting && 'h-12 px-6 text-base')}
                            disabled={state.understanding.length === 0}
                            onClick={() => send('POST', 'reveal')}
                          >
                            {t('understand.reveal')}
                          </Button>
                        </div>
                      )}
                    </>
                  )}
                </section>

                {/* Keyed by story, so a draft never carries over to the next one. */}
                <section key={current.id} aria-labelledby="notes-heading" className="space-y-3">
                  <h3 id="notes-heading" className="font-semibold">
                    {t('notes.title')}
                  </h3>
                  <Notes
                    readOnly={readOnly}
                    saved={state.notes}
                    onSave={async (notes) =>
                      setError(
                        await errorMessage(
                          api('POST', `${base}/stories/${current.id}/notes`, { notes }),
                        ),
                      )
                    }
                  />
                </section>

                <section aria-labelledby="criteria-heading" className="space-y-3">
                  <h3 id="criteria-heading" className="font-semibold">
                    {t('criteria.title')}
                  </h3>
                  {state.criteria.length > 0 && (
                    <ul className="space-y-1">
                      {state.criteria.map((criterion) => (
                        <li key={criterion.id} className="flex items-start gap-2">
                          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 py-1.5 text-sm">
                            {readOnly ? (
                              <Check
                                aria-hidden
                                className={cn('mt-0.5 size-4 shrink-0', !criterion.done && 'invisible')}
                              />
                            ) : (
                              <Checkbox
                                className="mt-0.5"
                                checked={criterion.done}
                                onCheckedChange={(done) =>
                                  send('POST', `criteria/${criterion.id}/done`, {
                                    done: done === true,
                                  })
                                }
                              />
                            )}
                            <span className={cn('wrap-anywhere', criterion.done && 'text-muted-foreground line-through')}>
                              {criterion.text}
                            </span>
                          </label>
                          {!readOnly && (
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={t('criteria.remove', { text: criterion.text })}
                              onClick={() => send('DELETE', `criteria/${criterion.id}`)}
                            >
                              <X />
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {!readOnly && (
                    <InlineForm
                      label={t('criteria.newLabel')}
                      placeholder={t('criteria.newPlaceholder')}
                      submitLabel={t('add')}
                      action={(text) =>
                        errorMessage(api('POST', `${base}/stories/${current.id}/criteria`, { text }))
                      }
                    />
                  )}
                </section>

                <section key={`outcome-${current.id}`} aria-labelledby="outcome-heading" className="space-y-3">
                  <h3 id="outcome-heading" className="font-semibold">
                    {t('outcome.title')}
                  </h3>
                  <Outcome
                    story={current}
                    outcome={current.outcome}
                    splitTitles={state.splitTitles}
                    canChange={facilitating}
                    base={`${base}/stories/${current.id}`}
                    sync={sync}
                    onSync={setSync}
                    onChange={async (outcome, splitTitles) =>
                      setError(
                        await errorMessage(
                          api('POST', `${base}/stories/${current.id}/outcome`, {
                            outcome,
                            splitTitles,
                          }),
                        ),
                      )
                    }
                  />
                </section>
              </div>
            )}
            </>
            )}
          </section>

          <aside
            hidden={presenting}
            aria-labelledby="stories-heading"
            className="space-y-5 lg:sticky lg:top-18 lg:order-first lg:max-h-[calc(100svh-6rem)] lg:overflow-y-auto lg:overscroll-contain lg:border-r lg:border-hairline lg:pr-4 lg:pb-4"
          >
            <div className="space-y-1">
              <h2 id="stories-heading" className="font-semibold">
                {t('stories.title')}
              </h2>
              {asyncRevealed && (
                <p className="text-xs text-muted-foreground">{t('async.prioritizedHint')}</p>
              )}
            </div>

            {!storiesReadOnly && !asyncOpen && state.readyToPlan > 0 && planReady}

            {/* Adding comes before the list, so it is always within reach
                however long the list grows. */}
            {!storiesReadOnly && (
              <div className="space-y-3">
                {addStory}
                <ImportStories importPath={`${base}/import`} />
              </div>
            )}

            <ol className="divide-y overflow-hidden rounded-lg border bg-card">
              {state.stories.map((story) => {
                const selected = story.id === (asyncOpen ? viewed?.id : current?.id);
                const myAsyncCheck = asyncOpen ? state.async?.myChecks[story.id] : undefined;
                const revealedStoryChecks = asyncRevealed
                  ? (state.async?.results[story.id] ?? []).map((entry) => entry.value)
                  : [];
                const low = asyncRevealed && isLowUnderstanding(revealedStoryChecks);
                return (
                <li
                  key={story.id}
                  className={cn(
                    'flex items-start gap-2 py-1.5 pr-1.5 pl-3',
                    selected && 'bg-meeting-soft',
                    low && !selected && 'bg-warning-soft/30',
                    low && 'shadow-[inset_3px_0_0_var(--color-warning-text)]',
                  )}
                >
                  <div className="min-w-0 flex-1 py-1">
                    {asyncOpen || facilitating ? (
                      <button
                        className="block w-full rounded-sm text-left text-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-10"
                        aria-current={selected}
                        title={story.title}
                        onClick={() =>
                          asyncOpen
                            ? setViewingId(story.id)
                            : send('POST', 'current-story', { storyId: story.id })
                        }
                      >
                        <span className="line-clamp-2 wrap-anywhere">{story.title}</span>
                      </button>
                    ) : (
                      <p
                        className="py-1 text-sm"
                        aria-current={selected}
                        title={story.title}
                      >
                        <span className="line-clamp-2 wrap-anywhere">{story.title}</span>
                      </p>
                    )}
                    <div className="mt-0.5 flex flex-wrap items-center gap-2">
                      {story.externalKey &&
                        (story.externalUrl ? (
                          <a
                            className="text-xs font-semibold text-brand-text underline underline-offset-2"
                            href={story.externalUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {story.externalKey}
                          </a>
                        ) : (
                          <span className="text-xs font-semibold text-muted-foreground">
                            {story.externalKey}
                          </span>
                        ))}
                      {story.hasNotes && (
                        <span
                          className="inline-flex items-center gap-1 text-xs text-muted-foreground"
                          title={t('async.hasNotes')}
                        >
                          <MessageSquareText aria-hidden className="size-3" />
                          <span className="sr-only">{t('async.hasNotes')}</span>
                        </span>
                      )}
                      {low && (
                        <Badge
                          variant="outline"
                          className="gap-1 border-transparent bg-warning-soft px-1.5 py-0 text-xs text-warning-text"
                        >
                          <AlertTriangle aria-hidden className="size-3" />
                          {t('async.lowUnderstanding')}
                        </Badge>
                      )}
                    </div>
                  </div>
                  {asyncOpen && !guest && (
                    myAsyncCheck ? (
                      <Badge variant="secondary" className="mt-1.5 shrink-0 gap-1">
                        <Check aria-hidden className="size-3" />
                        <span className="sr-only">{t('async.youCheckedSr')}</span>
                        {t(`understand.short.${myAsyncCheck}`)}
                      </Badge>
                    ) : (
                      <span className="mt-2 shrink-0 text-xs text-muted-foreground">
                        {t('async.notChecked')}
                      </span>
                    )
                  )}
                  {!asyncOpen && story.outcome && (
                    <Badge variant="outline" className={cn('mt-1.5', outcomeStyle[story.outcome])}>
                      {story.planned ? t('outcome.plannedBadge') : t(`outcome.${story.outcome}`)}
                    </Badge>
                  )}
                  {!storiesReadOnly && (
                    <ConfirmButton
                      tone="destructive"
                      size="icon"
                      className="size-8 shrink-0 text-muted-foreground"
                      aria-label={t('stories.remove', { title: story.title })}
                      title={t('stories.removeTitle', { title: story.title })}
                      description={t('stories.removeDescription')}
                      confirmLabel={t('stories.removeConfirm')}
                      onConfirm={() => send('DELETE', `stories/${story.id}`)}
                    >
                      <X />
                    </ConfirmButton>
                  )}
                </li>
                );
              })}
            </ol>
          </aside>
        </div>
        </>
      )}
    </div>
  );
}
