import {
  cardNumber,
  EXTRA_CARDS,
  isNumeric,
  MAX_BULK_STORIES,
  SESSION_DELETED_CLOSE_CODE,
  suggestEstimate,
  TRACKERS,
  trackerNames,
  type PlanningState,
  type ReferenceStoriesInfo,
  type SendEstimatesResult,
  type StoryDetails as StoryDetailsData,
} from '@openscrum/shared';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookMarked,
  Check,
  ChevronDown,
  Ellipsis,
  Hand,
  ListChecks,
  ListOrdered,
  ListPlus,
  LogOut,
  Pencil,
  RefreshCw,
  Send,
  SkipForward,
  X,
} from 'lucide-react';
import type { TFunction } from 'i18next';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useKeepFocus, useLiveSocket, useStoryAnnouncement } from '@/lib/live-socket';
import { cn } from '@/lib/utils';
import { useFormat } from '../i18n';
import { api, errorMessage } from '../api.ts';
import { ConfirmButton, ErrorMessage, InlineForm, PageTitle } from '../ui.tsx';
import { ImportStories } from './ImportStories.tsx';
import { ConfidenceVotePanel, StartConfidenceVoteCard } from './confidence/ConfidenceVotePanel.tsx';
import { Observers } from './planning/Observers.tsx';
import { PinReferenceDialog, ReferenceStoriesPanel } from './planning/ReferenceStories.tsx';
import { BackToMeeting, MeetingLoading } from './meeting/MeetingHeader.tsx';
import { usePresenting } from './meeting/presenting.ts';
import { useReveal, useSettled } from './meeting/reveal.ts';
import { Sheet } from './meeting/Sheet.tsx';
import { cardShape } from './meeting/stage/card.tsx';
import { ParticipantTiles } from './meeting/stage/ParticipantTiles.tsx';
import { progressCount, StageProgress } from './meeting/stage/StageProgress.tsx';
import { cardKey, cardShortcuts, useShortcuts, useShortcutsOn } from './meeting/shortcuts.ts';
import { ShortcutsSwitch } from './meeting/ShortcutsSwitch.tsx';
import { Timer } from './meeting/Timer.tsx';
import { LG, useMediaQuery } from './meeting/useMediaQuery.ts';
import { isContinuous, verdictOf, type Verdict } from './meeting/verdict.ts';
import { AsyncBanner } from './retrospectives/AsyncMeeting.tsx';
import { SessionSummary } from './SessionSummary.tsx';
import { SessionHeader } from './SessionTitle.tsx';
import { refreshStories, StoryDetails } from './StoryDetails.tsx';
import { useStorySync } from './tracker/useStorySync.ts';
import { CardFace, isLong, RevealedCards, RevealVerdict, VoteSpread } from './VoteSpread.tsx';

/**
 * Keeps the session's state up to date over a WebSocket, reconnecting if the
 * connection drops. `state` is undefined while loading and null if the session
 * cannot be opened. If someone deletes the session, goes back to the list of
 * sessions and says so.
 */
function usePlanningSession(id: string) {
  const { t } = useTranslation('planning');
  const navigate = useNavigate();
  return useLiveSocket<PlanningState>(`/ws/planning/${id}`, `/api/planning/sessions/${id}`, (event) => {
    if (event.code !== SESSION_DELETED_CLOSE_CODE) return false;
    navigate('/planning', { replace: true, state: { notice: t('session.deleted') } });
    return true;
  });
}

/**
 * Where a vote sorts among revealed ones: in the order of the session's cards
 * (numbers in numeric order), then ? and the break card, then no vote.
 */
function rank(value: string | null | undefined, cards: string[]) {
  if (value == null) return Number.MAX_SAFE_INTEGER;
  const number = isNumeric(cards) ? cardNumber(value) : null;
  if (number !== null) return number;
  const index = cards.indexOf(value);
  return index === -1 ? Number.MAX_SAFE_INTEGER - 1 : index;
}

const cardName = (value: string, t: TFunction) => (value === '☕' ? t('spread.break') : value);

/** Names in a list, e.g. "Jira and Linear", the way the language in use writes one. */
const nameList = (names: string[], locale: string | undefined) =>
  new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(names);

/** The trackers a session's stories came from, e.g. "Jira and Linear". */
const trackersIn = (stories: PlanningState['stories'], locale: string | undefined) =>
  nameList(
    TRACKERS.filter((provider) => stories.some((story) => story.source === provider)).map(
      (provider) => trackerNames[provider],
    ),
    locale,
  );

/**
 * A short summary of revealed votes: "Everyone chose 5", or for numeric cards
 * how far they spread ("Votes 5–13"), and for others the most common card
 * ("Most common: M and L"). Only evenly spaced numbers, such as 1 to 10, give
 * their average instead ("Average 4.3"): on Fibonacci cards an average such
 * as 9 is no card at all.
 */
function describeVotes(
  votes: readonly string[],
  cards: readonly string[],
  t: TFunction,
  locale: string | undefined,
) {
  if (votes.length > 1 && votes.every((vote) => vote === votes[0])) {
    return t('votes.everyone', { card: votes[0] });
  }
  if (isNumeric(cards)) {
    const numbers = votes.flatMap((vote) => cardNumber(vote) ?? []);
    if (numbers.length === 0) return t('votes.noNumeric');
    if (!isContinuous(cards)) {
      const { range } = verdictOf(votes, cards);
      if (!range) return t('votes.noNumeric');
      return t('summary.votes', { range: range.low === range.high ? range.low : `${range.low}–${range.high}` });
    }
    const average = numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
    return t('votes.average', {
      average: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(average),
    });
  }
  const counts = new Map<string, number>();
  for (const vote of votes) {
    if (cards.includes(vote)) counts.set(vote, (counts.get(vote) ?? 0) + 1);
  }
  if (counts.size === 0) return t('votes.noneToCount');
  const most = Math.max(...counts.values());
  // Listed in the order of the cards, so that "S and M" never reads "M and S".
  return t('votes.mostCommon', {
    cards: nameList(
      cards.filter((card) => counts.get(card) === most),
      locale,
    ),
  });
}

/** The providers whose agreed estimates have not reached the tracker yet, and so can be sent. */
const unsentProviders = (state: PlanningState) =>
  TRACKERS.filter((provider) =>
    state.stories.some(
      (story) =>
        story.source === provider &&
        story.estimate !== null &&
        !story.estimateSentAt &&
        state.estimateWriteBack[provider],
    ),
  );

/** Whether a story's estimate has reached its tracker, or why it has not. */
function EstimateSent({
  story,
  mode,
}: {
  story: PlanningState['stories'][number];
  mode: 'manual' | 'automatic' | undefined;
}) {
  const { t } = useTranslation('planning');
  if (!story.source || story.estimate === null || !mode) return null;
  const name = trackerNames[story.source];
  if (story.estimateSentAt) {
    return <p className="text-xs text-muted-foreground">{t('estimate.sent', { name })}</p>;
  }
  if (story.estimateError) {
    return (
      <p role="alert" className="text-xs text-destructive wrap-anywhere">
        {t('estimate.notSent', { name, error: story.estimateError })}
      </p>
    );
  }
  return <p className="text-xs text-muted-foreground">{t('estimate.notSentYet', { name })}</p>;
}

/**
 * Adds a pasted list of stories, one title per line, in one request. Blank
 * lines are left out. The server stops it at the same number.
 */
function AddSeveral({ path }: { path: string }) {
  const { t } = useTranslation('planning');
  const id = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const titles = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (!open) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="-ml-2 text-muted-foreground"
        onClick={() => setOpen(true)}
      >
        <ListPlus />
        {t('addSeveral.open')}
      </Button>
    );
  }
  return (
    <form
      className="space-y-2"
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        const failure = await errorMessage(api('POST', path, { titles }));
        setError(failure);
        setPending(false);
        if (!failure) {
          setText('');
          setOpen(false);
        }
      }}
    >
      <Label htmlFor={id}>{t('addSeveral.label')}</Label>
      <Textarea
        id={id}
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={6}
        className="max-h-60"
        placeholder={t('addSeveral.placeholder')}
        autoFocus
      />
      {titles.length > MAX_BULK_STORIES && (
        <p role="status" className="text-sm text-destructive">
          {t('addSeveral.tooMany', { count: titles.length, max: MAX_BULK_STORIES })}
        </p>
      )}
      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || titles.length === 0 || titles.length > MAX_BULK_STORIES}>
          {t('addSeveral.submit', { count: Math.max(titles.length, 1) })}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          {t('cancel', { ns: 'common' })}
        </Button>
      </div>
    </form>
  );
}

/**
 * What the host does about the verdict, right under it: save the suggested
 * card, or vote again. Another card can be chosen to save instead; with
 * nothing to suggest, the cards are open from the start. Nothing is saved
 * until Save is chosen, and both ignore taps until `settled`, so that a tap
 * meant for something else as the reveal lands does nothing.
 *
 * After a `split` vote, talking it through and voting again is as likely as
 * saving, so Save and Vote again carry the same weight and neither is the default.
 */
function EstimatePicker({
  cards,
  suggestion,
  split,
  settled,
  presenting,
  onSave,
  onVoteAgain,
}: {
  cards: string[];
  suggestion: string | null;
  split: boolean;
  settled: boolean;
  presenting: boolean;
  onSave: (value: string) => void;
  onVoteAgain: () => void;
}) {
  const { t } = useTranslation('planning');
  const id = useId();
  const [choice, setChoice] = useState(suggestion);
  const [choosing, setChoosing] = useState(suggestion === null);
  const large = presenting && 'h-12 px-6 text-base';
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 lg:justify-center">
        {choice && (
          <Button
            size="lg"
            variant={split ? 'outline' : 'default'}
            className={cn(large)}
            aria-disabled={!settled}
            onClick={() => settled && onSave(choice)}
          >
            {t('estimate.save', { value: choice })}
          </Button>
        )}
        <Button
          size="lg"
          variant="outline"
          className={cn(large)}
          aria-disabled={!settled}
          onClick={() => settled && onVoteAgain()}
        >
          {t('session.voteAgain')}
        </Button>
        <Button
          size="lg"
          variant="ghost"
          className={cn(large)}
          aria-expanded={choosing}
          aria-controls={choosing ? id : undefined}
          onClick={() => setChoosing(!choosing)}
        >
          {t('reveal.another')}
          <ChevronDown className={cn('transition-transform duration-150 ease-out', choosing && 'rotate-180')} />
        </Button>
      </div>
      {choosing && (
        <div id={id} className="space-y-2">
          {!suggestion && <p className="text-sm text-fg-muted lg:text-center">{t('estimate.choose')}</p>}
          <div role="group" aria-label={t('estimate.agreed')} className="flex flex-wrap gap-1.5 lg:justify-center">
            {cards.map((value) => (
              <button
                key={value}
                type="button"
                className={cn(
                  cardShape,
                  'figures h-10 min-w-10 px-2 text-base transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  choice === value
                    ? 'border-meeting bg-meeting text-on-fill'
                    : 'border-hairline bg-panel text-fg hover:border-fg-muted',
                )}
                aria-pressed={choice === value}
                aria-label={value === suggestion ? t('estimate.suggestedCard', { value }) : value}
                onClick={() => setChoice(value)}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** The verdict in words, said to a screen reader whose focus stayed elsewhere when the votes were revealed. */
function spokenVerdict(verdict: Verdict, t: TFunction) {
  const { range, suggestion } = verdict;
  const what =
    verdict.votes === 0
      ? t('reveal.noVotes')
      : !range
        ? `${t('reveal.noSuggestion')}. ${t('reveal.onlyExtra')}`
        : verdict.agreed
          ? `${t('reveal.agreed')}. ${t('votes.everyone', { card: range.low })}.`
          : `${
              verdict.split
                ? t('reveal.split', { low: range.low, high: range.high })
                : t('reveal.votesOne', { card: range.low })
            }. ${t('reveal.suggested', { card: suggestion })}.`;
  return `${t('reveal.revealed')} ${what}`;
}

/** A key's name on a hint, as printed on the keyboard. */
const keyName = (key: string) => key.toUpperCase();

/**
 * The cards to vote with, in the meeting's colour once picked. Seven to a row
 * on a phone, so that a whole deck fits under the story; a wrapping row on a
 * tablet; and on a wide screen as wide as the stage, a usual deck in one row.
 * The keys of the keyboard pick them too (see cardKey), with a hint in the
 * corner of each card where there is a keyboard to press them on.
 */
function CardPicker({
  cards,
  value,
  onPick,
}: {
  cards: string[];
  value: string | null | undefined;
  onPick: (value: string) => void;
}) {
  const { t } = useTranslation('planning');
  // Without shortcuts (turned off on the Account page) the cards have no keys to show.
  const shortcuts = useShortcutsOn();
  const keys = cards.map((card, index, deck) => (shortcuts ? cardKey(card, index, deck) : undefined));
  useShortcuts(cardShortcuts(cards, onPick));
  return (
    <div
      className="grid grid-cols-7 gap-1.5 sm:flex sm:flex-wrap sm:gap-2 lg:grid lg:grid-cols-[repeat(auto-fit,minmax(3.5rem,1fr))]"
      role="group"
      aria-label={t('vote.yours')}
    >
      {cards.map((card, index) => (
        <button
          key={card}
          className={cn(
            cardShape,
            'figures relative h-14 w-full transition-[translate,background-color,border-color,color] duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:w-14 lg:w-full',
            cards.length > 14 ? 'sm:h-16 lg:h-20' : 'sm:h-20 lg:h-28',
            isLong(card) ? 'text-sm sm:text-base lg:text-xl' : 'text-lg sm:text-xl lg:text-2xl',
            value === card
              ? '-translate-y-1.5 border-meeting bg-meeting text-on-fill'
              : 'border-hairline bg-panel text-fg hover:-translate-y-0.5 hover:border-fg-muted',
          )}
          // A card is named by its face, which is what speech control users
          // say (the key hint is hidden from that name). Only the break card,
          // whose face is an icon, needs a name of its own.
          aria-label={cardName(card, t) === card ? undefined : cardName(card, t)}
          aria-pressed={value === card}
          aria-keyshortcuts={keys[index] && keyName(keys[index])}
          onClick={() => onPick(card)}
        >
          <CardFace value={card} />
          {keys[index] && (
            <kbd
              aria-hidden
              className={cn(
                'absolute top-1.5 left-2 hidden text-xs font-normal lg:pointer-fine:block',
                // On the picked card's fill a dimmed hint falls under 4.5:1.
                value !== card && 'opacity-60',
              )}
            >
              {keyName(keys[index])}
            </kbd>
          )}
        </button>
      ))}
    </div>
  );
}

/**
 * The presenter's own vote, on the shared screen, where their deck is not
 * shown: the deck's keys still pick a card (see cardKey), and this small chip
 * says only whether they have voted, never which card, so that the room sees
 * it at the reveal with everyone else's. A host who chose not to vote, or an
 * observer, is told so instead (`voting` false), and the keys do nothing.
 */
function PresenterVote({
  cards,
  voting,
  hosting,
  voted,
  onPick,
}: {
  cards: string[];
  voting: boolean;
  /** Whether the presenter hosts the session, which is what not voting is told as for them. */
  hosting: boolean;
  voted: boolean;
  onPick: (value: string) => void;
}) {
  const { t } = useTranslation('planning');
  useShortcuts(voting ? cardShortcuts(cards, onPick) : {});
  const shortcuts = useShortcutsOn();
  return (
    <p
      aria-live="polite"
      className={cn(
        'mx-auto mt-6 flex min-h-10 w-fit items-center gap-2 rounded-md border px-4 py-1.5 text-base',
        voting && !voted ? 'border-dashed border-fg-muted text-fg-muted' : 'border-hairline bg-panel text-fg-secondary',
      )}
    >
      {voting && voted && <Check aria-hidden className="size-4 text-success-text" />}
      {!voting
        ? hosting
          ? t('async.hostingNoVote')
          : t('observers.youWatch')
        : voted
          ? t('vote.presenterVoted')
          : shortcuts
            ? t('vote.presenterNotVoted')
            : t('vote.presenterNotVotedNoKeys')}
    </p>
  );
}

/** Reveal votes, which R chooses too. */
function RevealButton({
  presenting,
  disabled,
  onReveal,
}: {
  presenting: boolean;
  disabled: boolean;
  onReveal: () => void;
}) {
  const { t } = useTranslation('planning');
  useShortcuts({ r: () => !disabled && onReveal() });
  const shortcuts = useShortcutsOn();
  return (
    <Button
      size="lg"
      className={cn(presenting && 'h-12 px-6 text-base')}
      disabled={disabled}
      aria-keyshortcuts={shortcuts ? 'R' : undefined}
      onClick={onReveal}
    >
      {t('session.reveal')}
      {/* The shared screen is for the room, so it leaves the hint out. */}
      {!presenting && shortcuts && (
        <kbd
          aria-hidden
          className="hidden h-5 min-w-5 place-items-center rounded-sm border border-current/40 px-1 text-xs font-normal opacity-80 lg:pointer-fine:grid"
        >
          {keyName('r')}
        </kbd>
      )}
    </Button>
  );
}

/**
 * Voting in an async session: the story the person is on, with their own
 * vote and progress, and nobody else's. They go through the stories at their
 * own pace and can change any vote until the session ends.
 */
function AsyncVoting({
  sessionId,
  state,
  story,
  details,
  canVote,
  onVote,
  onOpen,
  queue,
  presenting,
}: {
  sessionId: string;
  state: PlanningState;
  story: PlanningState['stories'][number];
  details: StoryDetailsData | undefined;
  /** Opens the list of stories, where it is not beside the story; else it is left out. */
  queue?: (label: string) => ReactNode;
  /** Whether the viewer votes: not a guest, and not a facilitator who sits out. */
  canVote: boolean;
  onVote: (storyId: string, value: string) => void;
  onOpen: (storyId: string) => void;
  /** On a shared screen: the story large, and nothing of the presenter's own votes. */
  presenting: boolean;
}) {
  const { t } = useTranslation('planning');
  const meeting = state.async!;
  const myVote = meeting.myVotes[story.id];
  const at = state.stories.findIndex((candidate) => candidate.id === story.id);
  // The next story after this one that has no vote, starting again from the top.
  const next = [...state.stories.slice(at + 1), ...state.stories.slice(0, at)].find(
    (candidate) => !(candidate.id in meeting.myVotes),
  );
  const previous = state.stories[at - 1];

  const storyOf = t('async.storyOf', { current: at + 1, total: state.stories.length });

  return (
    <>
      <h2
        id="current-story"
        className={cn(
          'font-semibold text-balance wrap-anywhere',
          presenting ? 'text-5xl leading-tight' : 'text-xl sm:text-2xl',
        )}
      >
        {story.title}
      </h2>
      {/* Where the story is in the list, under its title. Beside the list it
          is left to the list, which marks the story. */}
      {presenting ? (
        <p className="mt-3 text-xl text-fg-muted">{storyOf}</p>
      ) : (
        queue && <div className="mt-3">{queue(storyOf)}</div>
      )}
      {details && !presenting && (
        <StoryDetails key={story.id} sessionId={sessionId} story={story} details={details} readOnly />
      )}
      {presenting ? null : canVote ? (
        <>
          <p aria-live="polite" className={cn('mt-3', myVote ? 'font-medium' : 'text-sm text-muted-foreground')}>
            {myVote
              ? t('async.youVoted', { card: cardName(myVote, t) })
              : t('async.choose')}
          </p>
          <div className="mt-6">
            <CardPicker
              cards={[...state.cards, ...EXTRA_CARDS]}
              value={myVote}
              onPick={(value) => onVote(story.id, value)}
            />
          </div>
        </>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">
          {state.viewerIsGuest
            ? t('async.guestsLook')
            : state.facilitated && state.facilitatorId === state.viewerId
              ? t('async.hostingNoVote')
              : t('observers.youWatch')}
        </p>
      )}
      <div className="mt-8 flex flex-wrap items-center gap-2">
        {previous && (
          <Button variant="ghost" onClick={() => onOpen(previous.id)}>
            <ArrowLeft />
            {t('async.previous')}
          </Button>
        )}
        {next && (
          <Button variant={myVote ? 'default' : 'outline'} onClick={() => onOpen(next.id)}>
            {myVote ? t('session.nextStory') : t('async.skip')}
            <ArrowRight />
          </Button>
        )}
        {/* `next` leaves out this story, so it needs a vote too before every story has one. */}
        {canVote && !next && myVote && (
          <p role="status" className="text-sm text-muted-foreground">
            {t('async.allVoted')}
          </p>
        )}
      </div>
    </>
  );
}

/**
 * After an async session is revealed: the spread of the votes on every
 * story, and one step that saves the card where everyone chose the same. The
 * stories whose votes differ are discussed live, as in any session.
 */
function AsyncResults({
  state,
  facilitating,
  onAccept,
  onDiscuss,
}: {
  state: PlanningState;
  facilitating: boolean;
  onAccept: () => void;
  onDiscuss: (storyId: string) => void;
}) {
  const { t, i18n } = useTranslation('planning');
  const meeting = state.async!;
  const stories = state.stories.filter((story) => (meeting.results[story.id] ?? []).length > 0);
  if (stories.length === 0) return null;

  return (
    <section aria-labelledby="async-results" className="mb-10 space-y-4 rounded-xl border bg-card p-5 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="space-y-1">
          <h2 id="async-results" className="font-semibold">
            {t('async.results')}
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            {t('async.resultsHint')}
            {facilitating && meeting.agreed > 0
              ? ` ${t('async.agreed', { count: meeting.agreed })}`
              : ''}
          </p>
        </div>
        {facilitating && meeting.agreed > 0 && (
          <Button onClick={onAccept}>
            <Check />
            {t('async.accept', { count: meeting.agreed })}
          </Button>
        )}
      </div>
      <ul className="divide-y rounded-lg border">
        {stories.map((story) => {
          const votes = meeting.results[story.id]!;
          const values = votes.map((vote) => vote.value);
          return (
            <li key={story.id}>
              <details className="group">
                <summary className="flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-sm pointer-coarse:min-h-12">
                  <span className="min-w-0 flex-1 font-medium wrap-anywhere">{story.title}</span>
                  <span className="text-muted-foreground">{describeVotes(values, state.cards, t, i18n.resolvedLanguage)}</span>
                  {story.estimate && (
                    <Badge variant="secondary" className="tabular-nums">
                      {story.estimate}
                    </Badge>
                  )}
                </summary>
                <div className="px-3 pb-4">
                  <VoteSpread votes={votes} cards={state.cards} suggestion={suggestEstimate(values, state.cards)} />
                  {facilitating && story.estimate === null && story.id !== state.currentStoryId && (
                    <Button variant="outline" size="sm" className="mt-4" onClick={() => onDiscuss(story.id)}>
                      {t('async.discuss')}
                    </Button>
                  )}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * For a guest, in the meeting bar: who they are here, and the way out.
 * Leaving closes the session, which takes them off the list of who is here;
 * their link still lets them back in until it runs out.
 */
function GuestLeave({ name, onLeave }: { name: string | undefined; onLeave: () => void }) {
  const { t } = useTranslation('planning');
  return (
    <>
      {name && (
        <span className="mr-2 truncate text-sm text-fg-muted max-sm:hidden">
          <Trans t={t} i18nKey="guest.joiningAs" values={{ name }} components={{ name: <span className="text-fg" /> }} />
        </span>
      )}
      <Button variant="ghost" onClick={onLeave}>
        <LogOut />
        <span className="max-sm:sr-only">{t('guest.leave')}</span>
      </Button>
    </>
  );
}

/** Scrolls the story being estimated into view, if it is not in view already. */
function showCurrentStory() {
  const story = document.getElementById('current-story')?.closest('section');
  if (!story) return;
  const { top } = story.getBoundingClientRect();
  // Already where the eye is: under the bar, in the top half of the screen.
  if (top >= 48 && top < innerHeight / 2) return;
  story.scrollIntoView({
    block: 'start',
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });
}

export function PlanningSession({
  onLeave,
}: {
  /** For a guest: leaves the session, which the guest's page then says. */
  onLeave?: (name: string) => void;
} = {}) {
  const { t, i18n } = useTranslation('planning');
  const format = useFormat();
  const id = useParams().id!;
  // A guest opens the session at /guest/:id, outside the app.
  const inGuestPage = useLocation().pathname.startsWith('/guest/');
  const { state, connected } = usePlanningSession(id);
  const [error, setError] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState<string>();
  const [sending, setSending] = useState(false);
  const [sendMessage, setSendMessage] = useState<string>();
  const [showSummary, setShowSummary] = useState(false);
  const [showConfidence, setShowConfidence] = useState(false);
  const [startingConfidence, setStartingConfidence] = useState(false);
  // The story whose title is being fixed, and the story being dragged and where it would land.
  const [editingId, setEditingId] = useState<string>();
  const [dragId, setDragId] = useState<string>();
  const [dropAt, setDropAt] = useState<{ id: string; after: boolean }>();
  // Said aloud after a story is moved, since a screen reader has no picture of the list.
  const [moved, setMoved] = useState('');
  const focusingTitle = useRef(false);
  // The list of stories is beside the story on a wide screen, and in a sheet otherwise.
  const wide = useMediaQuery(LG);
  const [queueOpen, setQueueOpen] = useState(false);
  // On a shared screen: the meeting large, without the presenter's own cards.
  const presenting = usePresenting();
  useKeepFocus(state);

  // In an async session each person is on a story of their own, so which one
  // is shown is theirs to choose here, and starts at the first they have not voted on.
  const [viewingId, setViewingId] = useState<string>();
  const asyncOpen = state?.async?.open === true;
  const viewedId = asyncOpen
    ? (state!.stories.find((story) => story.id === viewingId)?.id ??
      state!.async!.nextStoryId ??
      state!.stories[0]?.id)
    : undefined;
  const [viewedDetails, setViewedDetails] = useState<{ storyId: string; details: StoryDetailsData }>();
  useEffect(() => {
    if (!viewedId) return;
    api<StoryDetailsData>('GET', `/api/planning/sessions/${id}/stories/${viewedId}/details`).then(
      (details) => setViewedDetails({ storyId: viewedId, details }),
      () => setViewedDetails(undefined),
    );
  }, [id, viewedId]);

  // Anyone can reveal the votes unless the session is facilitated, so the
  // reveal can land while someone else is mid-tap. The estimate buttons that appear then stay inert for a moment, so
  // a tap aimed at something else cannot save an estimate by accident.
  const revealed = state?.revealed ?? false;
  const currentStoryId = state?.currentStoryId;
  const settled = useSettled(revealed, currentStoryId);
  // Where the story being estimated stands with its tracker, fetched again
  // whenever anything that could be sent changes. Not for guests, nor in an
  // archived session, where nothing can be sent, nor while async voting
  // shows each person a story of their own instead.
  const currentStory = state?.stories.find((story) => story.id === currentStoryId);
  const [sync, setSync] = useStorySync(
    state && currentStoryId && !state.archived && !state.viewerIsGuest && !asyncOpen
      ? `/api/planning/sessions/${id}/stories/${currentStoryId}`
      : undefined,
    JSON.stringify([currentStory?.title, currentStory?.externalKey, state?.currentStoryDetails]),
  );
  const announcement = useStoryAnnouncement(
    state !== undefined && state !== null,
    currentStoryId,
    state?.stories.find((story) => story.id === currentStoryId)?.title,
    t('session.nowEstimating'),
  );
  // The reveal itself, when it happens with the page open: the cards turn
  // over, the verdict settles, and focus moves to it.
  const revealRoot = useRef<HTMLDivElement>(null);
  const verdictHeading = useRef<HTMLHeadingElement>(null);
  const announceVerdict = useReveal(
    revealed,
    state ? (currentStoryId ?? null) : undefined,
    revealRoot,
    verdictHeading,
  );

  // When the story changes (an estimate saved, the next story chosen), the
  // new one comes into view, and the list of stories closes if it was open.
  // Not when the session first opens: that is where the page starts anyway.
  const shownStoryId = state ? ((asyncOpen ? viewedId : currentStoryId) ?? null) : undefined;
  const lastStoryId = useRef<string | null>(undefined);
  useEffect(() => {
    if (shownStoryId === undefined) return;
    const before = lastStoryId.current;
    lastStoryId.current = shownStoryId;
    if (before === undefined || before === shownStoryId) return;
    setQueueOpen(false);
    // After the page has drawn the new story.
    requestAnimationFrame(showCurrentStory);
  }, [shownStoryId]);

  const [references, setReferences] = useState<ReferenceStoriesInfo>();
  const [pinning, setPinning] = useState<{ id: string; title: string; estimate: string } | null>(null);
  const [pinNotice, setPinNotice] = useState<string>();
  const loadReferences = () => {
    api<ReferenceStoriesInfo>('GET', `/api/planning/sessions/${id}/reference-stories`).then(
      setReferences,
      () => {},
    );
  };
  useEffect(() => {
    if (!state) return;
    loadReferences();
    // Re-fetch when the session updates (for example after someone pins a reference story).
  }, [id, state]);

  if (state === undefined) return <MeetingLoading />;

  if (state === null) {
    return (
      <div className="mx-auto max-w-md space-y-4 py-16 text-center">
        <PageTitle title={t('session.notAvailable')} />
        <h1 className="text-2xl font-semibold tracking-tight">{t('session.notAvailable')}</h1>
        {inGuestPage ? (
          <p className="text-fg-secondary">
            {t('session.guestLinkGone')}
          </p>
        ) : (
          <>
            <p className="text-fg-secondary">
              {t('session.notExist')}
            </p>
            <Button asChild variant="outline">
              <Link to="/planning">{t('session.backToPlanning')}</Link>
            </Button>
          </>
        )}
      </div>
    );
  }

  const base = `/api/planning/sessions/${id}`;
  /** Sends an action to the server. The new state arrives over the WebSocket. */
  const send = async (method: 'POST' | 'DELETE', path: string, body?: object) => {
    setError(await errorMessage(api(method, `${base}/${path}`, body)));
  };

  const startConfidenceVote = async () => {
    setStartingConfidence(true);
    setError(undefined);
    try {
      await api<{ id: string }>('POST', `${base}/confidence-vote`, {});
      setShowSummary(false);
      setShowConfidence(true);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setStartingConfidence(false);
    }
  };

  const current = state.stories.find((story) => story.id === state.currentStoryId);
  const viewed = state.stories.find((story) => story.id === viewedId);
  const userId = state.viewerId;
  const voteOf = (id: string) => state.votes.find((vote) => vote.userId === id);
  const myVote = voteOf(userId)?.value;
  // Observers, a facilitator who chose not to vote among them, are left out
  // of the votes: nobody waits for them and the spread does not count them.
  // Once revealed, a round's votes stay as they are, so someone who chose to
  // watch after the reveal keeps their card in it, as the summary does.
  const observing = (id: string) => state.observers.includes(id);
  const votesHere = !observing(userId);
  const voterVotes = state.revealed ? state.votes : state.votes.filter((vote) => !observing(vote.userId));
  // Everyone here now who votes, plus anyone who voted and then left.
  const people = [
    ...state.participants,
    ...voterVotes.filter(
      (vote) => !state.participants.some((person) => person.userId === vote.userId),
    ),
  ].filter((person) => !observing(person.userId) || voterVotes.some((vote) => vote.userId === person.userId));
  // Guests are marked as such, whoever else is in the session.
  const guestMark = (person: { guest: boolean }) =>
    person.guest ? (
      <Badge variant="secondary" className="shrink-0">
        {t('session.guest')}
      </Badge>
    ) : null;
  // Hosting is only marked where it matters: in a hosted session.
  const facilitatorMark = (id: string) =>
    state.facilitated && id === state.facilitatorId ? (
      <Badge variant="outline" className="shrink-0">
        {t('session.host')}
      </Badge>
    ) : null;
  // An archived session can be looked at but not changed until it is restored.
  const readOnly = state.archived;
  // A guest can vote and look, but not change the session or bring anything into it.
  const guest = state.viewerIsGuest;
  const canEdit = !readOnly && !guest;
  // In a facilitated session only the facilitator gets the controls that move
  // the meeting on; everyone else does not see them.
  const facilitating = !readOnly && state.canFacilitate;
  // Only numbers add up: T-shirt sizes and other words have no total.
  const numeric = isNumeric(state.cards);
  const total = state.stories.reduce(
    (sum, story) => sum + (cardNumber(story.estimate ?? '') ?? 0),
    0,
  );
  const cards = [...state.cards, ...EXTRA_CARDS];
  const myName = [...state.participants, ...state.votes].find((person) => person.userId === userId)?.name;

  const addStory = (
    <InlineForm
      label={t('session.newStory')}
      placeholder={t('session.newStoryPlaceholder')}
      submitLabel={t('session.add')}
      action={(title) => errorMessage(api('POST', `${base}/stories`, { title }))}
    />
  );
  const addSeveral = <AddSeveral path={`${base}/stories/bulk`} />;
  const timer = <Timer kind="planning" id={id} canControl={!guest && state.canFacilitate} />;

  /** Moves a story to a place in the list, and says where it went. */
  const moveStory = async (
    story: PlanningState['stories'][number],
    body: { direction: 'up' | 'down' } | { beforeId: string | null },
  ) => {
    const from = state.stories.findIndex((candidate) => candidate.id === story.id);
    const before =
      'beforeId' in body ? state.stories.findIndex((candidate) => candidate.id === body.beforeId) : -1;
    const to =
      'direction' in body
        ? from + (body.direction === 'up' ? -1 : 1)
        : body.beforeId === null
          ? state.stories.length - 1
          : before > from
            ? before - 1
            : before;
    const failure = await errorMessage(api('POST', `${base}/stories/${story.id}/move`, body));
    setError(failure);
    if (!failure) setMoved(
        t('session.moved', { title: story.title, place: to + 1, total: state.stories.length }),
      );
  };

  /** What the revealed votes on the current story come to, with the card they point to. Only a suggestion. */
  const verdict = state.revealed
    ? verdictOf(
        voterVotes.flatMap((vote) => vote.value ?? []),
        state.cards,
      )
    : null;
  /** Whether there is another story without an estimate to move on to. */
  const hasNext = state.stories.some((story) => story.estimate === null && story.id !== current?.id);
  const voters = Math.max(people.length, voterVotes.length);
  /** Who is watching, apart from the voters, with the switches between voting and watching. */
  const observersRow = (className?: string) => (
    <Observers
      people={state.participants}
      observers={state.observers}
      you={userId}
      canChooseOwn={!readOnly}
      canChooseAny={facilitating}
      presenting={presenting}
      onChange={(role, personId) => send('POST', 'role', { role, personId })}
      className={className}
    />
  );
  /** Where a story is in the list, such as "Story 3 of 12". */
  const storyOf = (story: PlanningState['stories'][number]) =>
    t('session.storyOf', { current: state.stories.indexOf(story) + 1, total: state.stories.length });
  /** A person's marks on their tile and revealed card: Guest, Host. */
  const personMarks = (person: (typeof people)[number]) =>
    (guestMark(person) || facilitatorMark(person.userId)) && (
      <>
        {guestMark(person)}
        {facilitatorMark(person.userId)}
      </>
    );
  // The viewer's own cards: not once the votes are revealed, and not on a shared
  // screen, where only their keys vote (see PresenterVote).
  const voting = !state.revealed && !readOnly && votesHere && !presenting;
  /** Next story, for whoever may move the meeting on, while there is another story waiting. */
  const nextStory = (className?: string) =>
    facilitating &&
    hasNext && (
      <Button variant="ghost" size="sm" className={className} onClick={() => send('POST', 'next-story')}>
        <SkipForward />
        {t('session.nextStory')}
      </Button>
    );

  /** Where the list of stories is not beside the story, the button that opens it. Presenting has neither. */
  const queueButton =
    wide || presenting
    ? undefined
    : (label: string) => (
        <Button
          variant="outline"
          size="sm"
          aria-haspopup="dialog"
          onClick={() => setQueueOpen(true)}
        >
          <ListOrdered />
          {label}
        </Button>
      );

  // The list of stories: beside the story on a wide screen, in a sheet that
  // has its own heading otherwise.
  const queue = (
    // In the meeting's colour wherever it is drawn, the sheet included.
    <div data-meeting="planning" className="space-y-5">
      {(wide || (numeric && total > 0)) && (
        <div className="flex items-baseline justify-between gap-4">
          {wide && (
            <h2 id="stories-heading" className="font-semibold">
              {/* The space keeps the count a word of its own when read out: "Stories 3". */}
              {t('session.stories')}{' '}
              <span className="figures ml-1 font-normal text-fg-muted">{state.stories.length}</span>
            </h2>
          )}
          {numeric && total > 0 && (
            <p className="text-sm text-fg-muted">
              {t('summary.total', {
                total: format.number(total, { maximumFractionDigits: 1 }),
              })}
            </p>
          )}
        </div>
      )}
      {canEdit && state.stories.some((story) => story.source) && (
        <div className="-mt-3 space-y-1">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2"
            disabled={refreshing}
            onClick={async () => {
              setRefreshing(true);
              setRefreshMessage(await refreshStories(`${base}/refresh`, t));
              setRefreshing(false);
            }}
          >
            <RefreshCw className={cn(refreshing && 'animate-spin')} />
            {t('session.refreshAll', {
              names: trackersIn(state.stories, i18n.resolvedLanguage),
            })}
          </Button>
          {refreshMessage && (
            <p role="status" className="text-sm text-fg-muted">
              {refreshMessage}
            </p>
          )}
        </div>
      )}

      {state.canSendEstimates && !readOnly && unsentProviders(state).length > 0 && (
        <div className="-mt-3 space-y-1">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2"
            disabled={sending}
            onClick={async () => {
              setSending(true);
              setSendMessage(undefined);
              try {
                const { sent, failed } = await api<SendEstimatesResult>(
                  'POST',
                  `${base}/estimates/send`,
                );
                setSendMessage(
                  failed > 0
                    ? t('session.sendPartly', { sent, failed })
                    : t('session.sendDone', { count: sent }),
                );
              } catch (failure) {
                setSendMessage((failure as Error).message);
              }
              setSending(false);
            }}
          >
            <Send />
            {t('session.sendTo', {
              names: nameList(
                unsentProviders(state).map((provider) => trackerNames[provider]),
                i18n.resolvedLanguage,
              ),
            })}
          </Button>
          {sendMessage && (
            <p role="status" className="text-sm text-fg-muted">
              {sendMessage}
            </p>
          )}
        </div>
      )}

      {/* Adding comes before the list, so it is always within reach
          however long the list grows. */}
      {canEdit && (
        <div className="space-y-3">
          {addStory}
          {addSeveral}
          <ImportStories sessionId={id} />
        </div>
      )}
      <p role="status" className="sr-only">
        {moved}
      </p>

      <ol className="space-y-1">
        {state.stories.map((story, index) => {
          const here = story.id === (asyncOpen ? viewed?.id : current?.id);
          return (
            <li
              key={story.id}
              // Dragging is for a mouse; the menu moves a story by touch and keyboard.
              draggable={facilitating && editingId !== story.id}
              onDragStart={(event) => {
                setDragId(story.id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', story.id);
              }}
              onDragEnd={() => {
                setDragId(undefined);
                setDropAt(undefined);
              }}
              onDragOver={(event) => {
                if (!dragId || dragId === story.id) return;
                event.preventDefault();
                const box = event.currentTarget.getBoundingClientRect();
                setDropAt({ id: story.id, after: event.clientY > box.top + box.height / 2 });
              }}
              onDrop={(event) => {
                event.preventDefault();
                const target = dropAt;
                const dragged = state.stories.find((candidate) => candidate.id === dragId);
                setDragId(undefined);
                setDropAt(undefined);
                if (!target || !dragged) return;
                const at = state.stories.findIndex((candidate) => candidate.id === target.id);
                const beforeId = target.after ? (state.stories[at + 1]?.id ?? null) : target.id;
                if (beforeId !== dragged.id) void moveStory(dragged, { beforeId });
              }}
              className={cn(
                'flex items-start gap-2.5 rounded-md border py-1.5 pr-1 pl-2',
                here ? 'border-meeting bg-meeting-soft' : 'border-transparent',
                story.id === dragId && 'opacity-50',
                dropAt?.id === story.id &&
                  (dropAt.after
                    ? 'shadow-[inset_0_-2px_0_0_var(--color-meeting)]'
                    : 'shadow-[inset_0_2px_0_0_var(--color-meeting)]'),
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'figures mt-1 grid size-6 shrink-0 place-items-center rounded-md border text-xs',
                  here
                    ? 'border-meeting bg-meeting text-on-fill'
                    : 'border-hairline bg-panel text-fg-muted',
                )}
              >
                {index + 1}
              </span>
              {editingId === story.id ? (
                <form
                  className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 py-1"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    const title = String(new FormData(event.currentTarget).get('title') ?? '');
                    const failure = await errorMessage(
                      api('POST', `${base}/stories/${story.id}/title`, { title }),
                    );
                    setError(failure);
                    if (!failure) setEditingId(undefined);
                  }}
                >
                  <Input
                    name="title"
                    aria-label={t('session.storyTitle')}
                    defaultValue={story.title}
                    maxLength={200}
                    className="min-w-0 flex-1"
                    required
                    autoFocus
                  />
                  <Button type="submit" size="sm">
                    {t('session.save')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setEditingId(undefined)}
                  >
                    {t('cancel', { ns: 'common' })}
                  </Button>
                </form>
              ) : (
              <div className="min-w-0 flex-1 py-1">
                {asyncOpen || facilitating ? (
                  <button
                    className={cn(
                      'block w-full rounded-sm text-left text-sm hover:underline focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-10',
                      here ? 'font-medium text-fg' : 'text-fg-secondary',
                    )}
                    aria-current={here}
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
                    className={cn('text-sm', here ? 'font-medium text-fg' : 'text-fg-secondary')}
                    aria-current={here}
                    title={story.title}
                  >
                    <span className="line-clamp-2 wrap-anywhere">{story.title}</span>
                  </p>
                )}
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
                    <span className="text-xs font-semibold text-fg-muted">
                      {story.externalKey}
                    </span>
                  ))}
                <EstimateSent
                  story={story}
                  mode={story.source ? state.estimateWriteBack[story.source] : undefined}
                />
              </div>
              )}
              {story.estimate && (
                <Badge variant="success" className="figures mt-1.5">
                  {story.estimate}
                </Badge>
              )}
              {asyncOpen && state.async && !guest && votesHere && (
                state.async.myVotes[story.id] ? (
                  <Badge variant="secondary" className="figures mt-1.5">
                    <Check aria-hidden />
                    <span className="sr-only">{t('session.youVotedSr')}</span>
                    {cardName(state.async.myVotes[story.id]!, t)}
                  </Badge>
                ) : (
                  <span className="mt-2 text-xs text-fg-muted">{t('session.notVoted')}</span>
                )
              )}
              {(facilitating || (!guest && !readOnly && Boolean(story.estimate) && Boolean(references?.canManage))) &&
                editingId !== story.id && (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="shrink-0"
                      aria-label={t('session.storyOptions', { title: story.title })}
                    >
                      <Ellipsis />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="w-max"
                    onCloseAutoFocus={(event) => {
                      if (focusingTitle.current) event.preventDefault();
                      focusingTitle.current = false;
                    }}
                  >
                    {facilitating && index > 0 && (
                      <DropdownMenuItem onSelect={() => moveStory(story, { direction: 'up' })}>
                        <ArrowUp />
                        {t('session.moveUp')}
                      </DropdownMenuItem>
                    )}
                    {facilitating && index < state.stories.length - 1 && (
                      <DropdownMenuItem onSelect={() => moveStory(story, { direction: 'down' })}>
                        <ArrowDown />
                        {t('session.moveDown')}
                      </DropdownMenuItem>
                    )}
                    {facilitating && (
                      <DropdownMenuItem
                        onSelect={() => {
                          focusingTitle.current = true;
                          setEditingId(story.id);
                        }}
                      >
                        <Pencil />
                        {t('session.editTitle')}
                      </DropdownMenuItem>
                    )}
                    {!guest && !readOnly && story.estimate && references?.canManage && (
                      <DropdownMenuItem
                        onSelect={() =>
                          setPinning({ id: story.id, title: story.title, estimate: story.estimate! })
                        }
                      >
                        <BookMarked />
                        {t('references.pinAction')}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {facilitating && editingId !== story.id && (
                <ConfirmButton
                  tone="destructive"
                  size="icon"
                  className="shrink-0"
                  aria-label={t('session.remove', { title: story.title })}
                  title={t('session.removeTitle', { title: story.title })}
                  description={t('session.removeDescription')}
                  confirmLabel={t('session.removeConfirm')}
                  onConfirm={() => send('DELETE', `stories/${story.id}`)}
                >
                  <X />
                </ConfirmButton>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );

  return (
    // Presenting takes the whole width of the screen.
    <div
      data-meeting="planning"
      data-layout={presenting ? 'wide' : undefined}
      className={cn(presenting && 'mx-auto max-w-7xl')}
    >
      <SessionHeader
        state={state}
        // Presenting too: the shared screen keeps to the meeting, and everyone
        // in the call has the countdown in their own meeting bar.
        status={!readOnly && timer}
        host={
          readOnly
            ? undefined
            : {
                // Guests are never handed the role, so they are not offered.
                meeting: { ...state, participants: state.participants.filter((person) => !person.guest) },
                userId,
              }
        }
        summary={
          !guest && state.stories.length > 0
            ? {
                shown: showSummary,
                onToggle: () => {
                  setShowConfidence(false);
                  setShowSummary(!showSummary);
                },
                label: showSummary ? t('session.backToEstimating') : t('summary.title'),
                icon: ListChecks,
              }
            : undefined
        }
        share={guest ? undefined : { path: `/planning/${id}` }}
        actions={
          <>
            {(state.confidenceVote || (!guest && !readOnly && state.canFacilitate)) && (
              <Button
                variant={showConfidence ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => {
                  setShowSummary(false);
                  if (state.confidenceVote) setShowConfidence(!showConfidence);
                  else void startConfidenceVote();
                }}
              >
                <Hand aria-hidden />
                <span className="max-sm:sr-only">{t('session.confidenceVote')}</span>
              </Button>
            )}
            {onLeave && <GuestLeave name={myName} onLeave={() => onLeave(state.name)} />}
          </>
        }
      />

      {onLeave && myName && (
        <p className="mb-4 text-sm text-fg-muted sm:hidden">
          <Trans t={t} i18nKey="guest.joiningAs" values={{ name: myName }} components={{ name: <span className="text-fg" /> }} />
        </p>
      )}

      {(state.async || !connected || error || readOnly) && (
        <div className="mb-6 space-y-2">
          {state.async && (
            <AsyncBanner
              meeting={state.async}
              progress={(person) =>
                t('session.progress', { count: person.done, total: person.total ?? 0 })
              }
              onSwitch={() => send('POST', 'mode', { mode: 'live' })}
              switchDescription={t('session.switchDescription')}
            />
          )}
          {readOnly && (
            <Alert role="status">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                {t('session.archived')}
                {!guest && (
                  <Button size="sm" variant="outline" onClick={() => send('POST', 'restore')}>
                    {t('session.restore')}
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          {!connected && (
            <Alert role="status">
              <AlertDescription>{t('session.connectionLost')}</AlertDescription>
            </Alert>
          )}
          <ErrorMessage>{error}</ErrorMessage>
        </div>
      )}

      {showSummary && !guest && state.stories.length > 0 ? (
        <>
          <BackToMeeting label={t('session.backToEstimating')} onClick={() => setShowSummary(false)} />
          <SessionSummary
            sessionId={id}
            // Anything the summary shows changes this, so it is fetched again.
            version={JSON.stringify([state.stories, state.currentStoryId, state.revealed, state.confidenceVote])}
          />
        </>
      ) : showConfidence && state.confidenceVote ? (
        <div className="mx-auto max-w-3xl space-y-4">
          <BackToMeeting label={t('session.backFromConfidence')} onClick={() => setShowConfidence(false)} />
          <ConfidenceVotePanel voteId={state.confidenceVote.id} compact showFullViewLink={!guest} />
        </div>
      ) : state.stories.length === 0 ? (
        // Nothing to estimate yet, so adding a story is the whole page.
        !canEdit ? (
          <p className="text-fg-secondary">{t('summary.noStories')}</p>
        ) : (
          <div className="max-w-md space-y-5">
            <p className="text-fg-secondary">{t('session.addToStart')}</p>
            {addStory}
            {addSeveral}
            <ImportStories sessionId={id} />
          </div>
        )
      ) : (
        // The story being estimated leads. The queue of stories supports it:
        // to its left on a wide screen, and in a sheet on a narrow one.
        <>
        {state.async && !state.async.open && (
          <AsyncResults
            state={state}
            facilitating={facilitating}
            onAccept={() => send('POST', 'async/accept-agreed')}
            onDiscuss={(storyId) => send('POST', 'current-story', { storyId })}
          />
        )}
        <div className={cn('grid items-start gap-x-10', !presenting && 'lg:grid-cols-[19rem_minmax(0,1fr)]')}>
          {wide && !presenting && (
            <aside
              aria-labelledby="stories-heading"
              // As tall as the stage at least, so that its edge runs the stage's length.
              className="sticky top-18 max-h-[calc(100svh-6rem)] min-h-[calc(100svh-9.5rem-1px)] overflow-y-auto overscroll-contain border-r border-hairline pr-4 pb-4"
            >
              {queue}
            </aside>
          )}
          {/* The stage: on a wide screen it fills the screen under the meeting
              bar (3rem and its 1px edge, less the page's own 1.5rem above and
              5rem below), so the deck can run along its bottom; presenting,
              the meeting sits in its middle. */}
          <section
            aria-labelledby="current-story"
            className={cn(
              // 4rem from the top, of which the page's scroll-padding-top gives 4.5rem.
              'min-w-0 -scroll-mt-2',
              presenting
                ? 'flex min-h-[calc(100svh-9.5rem-1px)] flex-col justify-center'
                : 'lg:flex lg:min-h-[calc(100svh-9.5rem-1px)] lg:flex-col',
            )}
          >
            <p role="status" className="sr-only">
              {announcement}
            </p>
            <p role="status" className="sr-only">
              {announceVerdict && verdict ? spokenVerdict(verdict, t) : ''}
            </p>
            {pinNotice && (
              <Alert role="status" className="mb-4">
                <AlertDescription>{pinNotice}</AlertDescription>
              </Alert>
            )}
            {!presenting && <ReferenceStoriesPanel cards={cards} info={references} className="mb-4" />}
            {asyncOpen && viewed ? (
              <>
              <AsyncVoting
                sessionId={id}
                state={state}
                story={viewed}
                details={viewedDetails?.storyId === viewed.id ? viewedDetails.details : undefined}
                canVote={!guest && votesHere}
                onVote={(storyId, value) => send('POST', 'async/vote', { storyId, value })}
                onOpen={setViewingId}
                queue={queueButton}
                presenting={presenting}
              />
              {!guest && observersRow('mt-6')}
              </>
            ) : !current ? (
              <div className="space-y-6">
                <div className="space-y-4">
                  {queueButton?.(t('session.stories'))}
                  <p id="current-story" className={cn('text-fg-secondary', presenting && 'text-2xl')}>
                    {readOnly ? t('session.allEstimated') : t('session.allEstimatedChoose')}
                  </p>
                  {!state.confidenceVote && observersRow()}
                </div>
                {!presenting &&
                  (state.confidenceVote ? (
                    <ConfidenceVotePanel voteId={state.confidenceVote.id} compact showFullViewLink={!guest} />
                  ) : (
                    !guest &&
                    !readOnly && (
                      <StartConfidenceVoteCard
                        canStart={facilitating}
                        pending={startingConfidence}
                        onStart={startConfidenceVote}
                      />
                    )
                  ))}
              </div>
            ) : (
              <>
                {/* The story is a document of its own: on each person's screen
                    its title, facts and description sit together in one panel,
                    so it is plain where reading ends and voting begins. A long
                    description is cut to a few lines there, with Show more. */}
                <div
                  className={cn(
                    !presenting &&
                      'rounded-lg border border-hairline bg-panel p-4 sm:p-5 lg:mx-auto lg:w-full lg:max-w-3xl lg:p-6',
                  )}
                >
                  <h2
                    id="current-story"
                    className={cn(
                      'font-semibold text-balance wrap-anywhere',
                      presenting
                        ? 'mx-auto w-full max-w-5xl text-center text-5xl leading-tight xl:text-6xl'
                        : 'text-xl sm:text-2xl lg:text-3xl',
                    )}
                  >
                    {current.title}
                  </h2>
                  {/* Where the story is in the list, under its title: on the
                      shared screen, and on the button that opens the list where
                      it is not beside the story. Beside the story it is left to
                      the list, which marks the story. */}
                  {presenting ? (
                    <p className="mt-3 text-center text-2xl text-fg-muted">{storyOf(current)}</p>
                  ) : (
                    queueButton && <div className="mt-3">{queueButton(storyOf(current))}</div>
                  )}
                  {/* Each person has the details on their own screen; the shared one keeps to the story. */}
                  {state.currentStoryDetails && !presenting && (
                    // Keyed by story, so an edit or message left open does not
                    // carry over to the next story.
                    <StoryDetails
                      key={current.id}
                      sessionId={id}
                      story={current}
                      details={state.currentStoryDetails}
                      readOnly={!canEdit}
                      collapsible
                      sync={sync}
                      onSync={setSync}
                    />
                  )}
                </div>

                {verdict ? (
                  // Revealed: the verdict leads, with what to do about it right
                  // under it, then each person's card, lowest first, so that
                  // the outliers sit at the ends. On a wide screen the cards
                  // turn over where the deck was, along the bottom of the stage.
                  <div ref={revealRoot} className={presenting ? 'mt-12' : 'mt-6 lg:flex lg:flex-1 lg:flex-col'}>
                    <RevealVerdict verdict={verdict} headingRef={verdictHeading} presenting={presenting}>
                      {facilitating && (
                        <EstimatePicker
                          key={current.id}
                          cards={state.cards}
                          suggestion={verdict.suggestion}
                          split={verdict.split}
                          settled={settled}
                          presenting={presenting}
                          onSave={(value) => send('POST', 'estimate', { value })}
                          onVoteAgain={() => send('POST', 'reset')}
                        />
                      )}
                    </RevealVerdict>
                    <RevealedCards
                      presenting={presenting}
                      votes={[...people]
                        .sort(
                          (a, b) =>
                            rank(voteOf(a.userId)?.value, state.cards) -
                            rank(voteOf(b.userId)?.value, state.cards),
                        )
                        .map((person) => ({
                          userId: person.userId,
                          name: person.name,
                          value: voteOf(person.userId)?.value,
                          marks: personMarks(person),
                        }))}
                    />
                    <VoteSpread votes={voterVotes} cards={state.cards} folded />
                    {observersRow(presenting ? 'mt-8' : 'mt-4')}
                  </div>
                ) : (
                  <>
                    {/* Who has voted, in one row for up to eight people, so the cards below stay on screen however many join. */}
                    <ParticipantTiles
                      people={people.map((person) => ({
                        userId: person.userId,
                        name: person.name,
                        done: Boolean(voteOf(person.userId)),
                        marks: personMarks(person),
                      }))}
                      you={userId}
                      presenting={presenting}
                      label={t('session.votes')}
                      doneLabel={t('session.voted')}
                      pendingLabel={t('session.thinking')}
                      className={presenting ? 'mt-10 justify-center' : 'mt-5 lg:mt-8 lg:justify-center'}
                    />
                    <StageProgress
                      done={voterVotes.length}
                      total={voters}
                      presenting={presenting}
                      className={presenting ? 'mx-auto mt-8 w-full max-w-2xl' : 'mt-4 lg:mx-auto lg:mt-6 lg:w-full lg:max-w-xl'}
                    >
                      <Trans
                        t={t}
                        i18nKey="session.votedOf"
                        count={voterVotes.length}
                        values={{ total: voters }}
                        components={{ count: progressCount }}
                      />
                    </StageProgress>
                    {observersRow(presenting ? 'mt-6' : 'mt-3 lg:justify-center')}
                    {facilitating && (
                      <div className={cn(presenting ? 'mt-10 text-center' : 'mt-5 lg:mt-8 lg:text-center')}>
                        <RevealButton
                          presenting={presenting}
                          disabled={voterVotes.length === 0}
                          onReveal={() => send('POST', 'reveal')}
                        />
                      </div>
                    )}
                    {/* Presenting, the deck stays off the shared screen, but its keys still vote. */}
                    {presenting && !readOnly && (
                      <PresenterVote
                        cards={cards}
                        voting={votesHere}
                        hosting={state.facilitated && state.facilitatorId === userId}
                        voted={Boolean(voteOf(userId))}
                        onPick={(value) => send('POST', 'vote', { value })}
                      />
                    )}
                    {/* The presenter's own card is theirs alone, so it stays off
                        the shared screen. On a wide screen the deck runs along
                        the bottom of the stage, with Next story at its end. */}
                    {voting && (
                      <div className="mt-5 space-y-2 lg:mt-auto lg:pt-10">
                        <CardPicker
                          cards={cards}
                          value={myVote}
                          onPick={(value) => send('POST', 'vote', { value })}
                        />
                        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1">
                          <p aria-live="polite" className="text-sm text-fg-muted">
                            {myVote ? t('vote.youPicked', { card: cardName(myVote, t) }) : t('vote.pick')}
                          </p>
                          {nextStory('-mr-2')}
                        </div>
                        {/* A guest has no Account page, where members turn the card keys off (WCAG 2.1.4). */}
                        {guest && <ShortcutsSwitch />}
                      </div>
                    )}
                  </>
                )}

                {!voting && nextStory() && (
                  <div className={cn('mt-6', presenting ? 'text-center' : 'lg:text-center')}>
                    {nextStory(cn(!presenting && '-ml-2'))}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
        {!wide && (
          <Sheet open={queueOpen} onOpenChange={setQueueOpen} title={t('session.stories')}>
            {queue}
          </Sheet>
        )}
        <PinReferenceDialog
          open={pinning !== null}
          onOpenChange={(open) => {
            if (!open) setPinning(null);
          }}
          sessionId={id}
          story={pinning}
          onPinned={(card) => {
            setPinNotice(t('references.pinned', { card }));
            loadReferences();
          }}
        />
        </>
      )}
    </div>
  );
}
