import {
  RETRO_PHASES,
  SESSION_DELETED_CLOSE_CODE,
  trackerNames,
  type AsyncRetrospectiveState,
  type MeetingGuestState,
  type RetroAction,
  type RetrospectiveState,
  type RetroSendTarget,
  type TrackerProvider,
} from '@openscrum/shared';
import { Check, ChevronRight, ExternalLink, FolderInput, Minus, Pencil, Plus, Settings2, Undo2, X } from 'lucide-react';
import { useContext, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { GuestLeave, GuestLink, GuestMark } from '@/components/GuestLink';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { useKeepFocus, useLiveSocket } from '@/lib/live-socket';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '../../api.ts';
import { initials, OrganisationContext } from '../../organisation.ts';
import { Button, ErrorMessage, Form, InlineForm } from '../../ui.tsx';
import { MeetingHeader, MeetingLoading } from '../meeting/MeetingHeader.tsx';
import { usePresenting } from '../meeting/presenting.ts';
import { useReveal } from '../meeting/reveal.ts';
import { TurningCard } from '../meeting/stage/card.tsx';
import { Timer } from '../meeting/Timer.tsx';
import { AsyncBanner } from './AsyncMeeting.tsx';
import { ChooseDestination } from './ChooseDestination.tsx';
import { RetrospectiveSummary } from './RetrospectiveSummary.tsx';
import { useRetroText } from './useRetroText.ts';

type Card = RetrospectiveState['cards'][number];

/**
 * Keeps the retrospective's state up to date over a WebSocket, reconnecting if
 * the connection drops. `state` is undefined while loading and null if the
 * retrospective cannot be opened. If someone deletes the retrospective, goes
 * back to the list and says so.
 */
function useRetrospective(id: string) {
  const { t } = useTranslation('retrospectives');
  const navigate = useNavigate();
  return useLiveSocket<AsyncRetrospectiveState & MeetingGuestState>(
    `/ws/retrospectives/${id}`,
    `/api/retrospectives/${id}`,
    (event) => {
      if (event.code !== SESSION_DELETED_CLOSE_CODE) return false;
      navigate('/retrospectives', {
        replace: true,
        state: { notice: t('deleted') },
      });
      return true;
    },
  );
}

/** The columns' grid: two across on a tablet, more on a wide screen, one on a phone. */
const columnGrid = (count: number) =>
  cn(
    'grid items-start gap-6 md:grid-cols-2',
    count === 3 && 'lg:grid-cols-3',
    count === 4 && 'lg:grid-cols-4',
    count >= 5 && 'lg:grid-cols-3',
  );

/**
 * A column's colour, as a CSS colour: `--column-1` to `--column-6` by its
 * place on the board, so any template, a team's own included, colours the
 * same way. The hues are neutral, never green, amber or red, which mean state:
 * a column says where a card came from, not how it went. It is only ever a
 * dot and an edge beside the column's name, never the only sign of a column.
 */
const columnColour = (columns: RetrospectiveState['columns'], key: string) =>
  `var(--column-${(Math.max(0, columns.findIndex((column) => column.key === key)) % 6) + 1})`;

/**
 * A column, edged quietly in its colour. Mixed in OKLab, which keeps the
 * hue: in OKLCH an amber edge would turn pink on its way to the grey.
 */
const columnStyle = (colour: string): CSSProperties => ({
  borderColor: `color-mix(in oklab, ${colour} 45%, var(--hairline))`,
});

/** The dot of a column's colour, with its name for those who cannot see it. */
function ColumnDot({ colour, name }: { colour: string; name?: string }) {
  return (
    <>
      <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: colour }} />
      {name && <span className="sr-only">{name}: </span>}
    </>
  );
}

/**
 * One card, with a menu to move it into a group. Inside its column it needs
 * nothing more; inside a group, which gathers cards from any column, it says
 * which column it came from. Once the cards are revealed it `turns` over from
 * its back, in the meeting's colour, as the reveal plays (see useReveal).
 */
function CardView({
  card,
  columns,
  groups,
  canMove,
  onMove,
  onRemove,
  onEdit,
  showColumn = false,
  large = false,
  turns = false,
}: {
  card: Card;
  columns: RetrospectiveState['columns'];
  groups: RetrospectiveState['groups'];
  /** Says which column the card came from: for a card in a group. */
  showColumn?: boolean;
  /** Whether the card can be moved into a group right now. */
  canMove: boolean;
  onMove: (groupId: string | 'new' | null) => void;
  /** Set while writing, for your own cards. */
  onRemove?: () => void;
  /** Set while writing, for your own cards. Resolves with what went wrong, if anything. */
  onEdit?: (text: string) => Promise<string | undefined>;
  /** Readable across a room, for the presenter view. */
  large?: boolean;
  turns?: boolean;
}) {
  const { t } = useTranslation('retrospectives');
  const text = useRetroText();
  const found = columns.find((entry) => entry.key === card.column);
  const column = found && text.column(found);
  const [editing, setEditing] = useState(false);
  const [editError, setEditError] = useState<string>();

  if (editing && onEdit) {
    return (
      <li className="rounded-lg border bg-card p-3 text-sm">
        <form
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const text = String(new FormData(event.currentTarget).get('text') ?? '');
            const failure = await onEdit(text);
            setEditError(failure);
            if (!failure) setEditing(false);
          }}
          onKeyDown={(event) => event.key === 'Escape' && setEditing(false)}
        >
          <Input
            name="text"
            aria-label={t('card.text')}
            defaultValue={card.text}
            maxLength={500}
            required
            autoFocus
          />
          <ErrorMessage>{editError}</ErrorMessage>
          <div className="flex gap-2">
            <Button type="submit" size="sm">
              {t('save')}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
              {t('cancel', { ns: 'common' })}
            </Button>
          </div>
        </form>
      </li>
    );
  }

  const body = (
    <div
      className={cn(
        'flex items-start gap-2 rounded-lg border bg-card',
        large ? 'p-4 text-lg' : 'p-3 text-sm',
        turns && 'backface-hidden',
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <p className="wrap-anywhere whitespace-pre-wrap">{card.text}</p>
        {showColumn && column && (
          <p className={cn('flex items-center gap-1.5 text-fg-muted', large ? 'text-sm' : 'text-xs')}>
            <span aria-hidden className="size-1.5 rounded-full" style={{ background: columnColour(columns, column.key) }} />
            {column.name}
          </p>
        )}
      </div>
      {onEdit && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('card.edit', { text: card.text })}
          onClick={() => setEditing(true)}
        >
          <Pencil />
        </Button>
      )}
      {onRemove && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('card.remove', { text: card.text })}
          onClick={onRemove}
        >
          <X />
        </Button>
      )}
      {canMove && (
        // A menu rather than dragging, so that it works by touch as well.
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="shrink-0">
              <FolderInput />
              {t('card.moveToGroup')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {groups
              .filter((group) => group.id !== card.groupId)
              .map((group) => (
                <DropdownMenuItem key={group.id} onSelect={() => onMove(group.id)}>
                  {group.title || t('card.group', { number: groups.indexOf(group) + 1 })}
                </DropdownMenuItem>
              ))}
            {groups.some((group) => group.id !== card.groupId) && <DropdownMenuSeparator />}
            {card.groupId ? (
              <DropdownMenuItem onSelect={() => onMove(null)}>{t('card.takeOut')}</DropdownMenuItem>
            ) : (
              <DropdownMenuItem onSelect={() => onMove('new')}>{t('card.newGroup')}</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
  return <li>{turns ? <TurningCard wide>{body}</TurningCard> : body}</li>;
}

/** Spends your votes on a card or group: how many you have put on it, with − and +. */
function VoteButtons({
  mine,
  votesLeft,
  label,
  onChange,
}: {
  mine: number;
  votesLeft: number;
  label: string;
  onChange: (count: number) => void;
}) {
  const { t } = useTranslation('retrospectives');
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label={t('votes.yours', { label })}>
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={t('votes.takeBack')}
        disabled={mine === 0}
        onClick={() => onChange(mine - 1)}
      >
        <Minus />
      </Button>
      <span className="w-6 text-center font-medium tabular-nums" aria-live="polite">
        {mine}
      </span>
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={t('votes.add')}
        disabled={votesLeft === 0}
        onClick={() => onChange(mine + 1)}
      >
        <Plus />
      </Button>
    </div>
  );
}

/** An action item, with a checkbox to mark it done, and what became of sending it to a tracker. */
function ActionItem({
  action,
  sendTo,
  onSend,
  onDone,
  onRemove,
  readOnly,
}: {
  action: RetroAction;
  /** The trackers it can be sent to. Empty hides the buttons. */
  sendTo: RetroSendTarget[];
  onSend: (provider: TrackerProvider) => void;
  onDone: (done: boolean) => void;
  onRemove?: () => void;
  /** An archived retrospective's action items can be read but not changed. */
  readOnly: boolean;
}) {
  const { t } = useTranslation('retrospectives');
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <Checkbox
        checked={action.done}
        disabled={readOnly}
        aria-label={t('action.done', { title: action.title })}
        onCheckedChange={(checked) => onDone(checked === true)}
      />
      <div className="min-w-0 flex-1">
        <p className={cn('wrap-anywhere', action.done && 'text-muted-foreground line-through')}>
          {action.title}
        </p>
        {action.owner && <p className="text-sm text-muted-foreground">{action.owner.name}</p>}
        {action.sendError && (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {t('action.notSent', { error: action.sendError })}
          </p>
        )}
      </div>
      {action.sent ? (
        <a
          href={action.sent.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex shrink-0 items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
          aria-label={t('action.opensIn', {
            key: action.sent.key,
            tracker: trackerNames[action.sent.provider],
          })}
        >
          {action.sent.key}
          <ExternalLink className="size-3.5" aria-hidden />
        </a>
      ) : (
        sendTo.map(({ provider }) => (
          <Button
            key={provider}
            variant="outline"
            size="sm"
            className="shrink-0"
            aria-label={t('action.sendLabel', { title: action.title, tracker: trackerNames[provider] })}
            onClick={() => onSend(provider)}
          >
            {t('action.send', { tracker: trackerNames[provider] })}
          </Button>
        ))
      )}
      {onRemove && (
        <Button variant="ghost" size="icon-sm" aria-label={t('action.remove', { title: action.title })} onClick={onRemove}>
          <X />
        </Button>
      )}
    </li>
  );
}

export function Retrospective({
  onLeave,
}: {
  /** For a guest: leaves the retrospective, which the guest's page then says. */
  onLeave?: (name: string) => void;
} = {}) {
  const { t } = useTranslation('retrospectives');
  const text = useRetroText();
  const id = useParams().id!;
  // A guest opens the retrospective at /guest/retrospectives/:id, outside the
  // app, where there is no organisation to list people from.
  const inGuestPage = useLocation().pathname.startsWith('/guest/');
  const organisation = useContext(OrganisationContext);
  const members = organisation?.organisation.members ?? [];
  const { state, connected } = useRetrospective(id);
  // On a shared screen: the board large, without the presenter's own cards and votes.
  const presenting = usePresenting();
  useKeepFocus(state);
  const [error, setError] = useState<string>();
  // Choosing where in a tracker action items go; `then` is the send that was waiting for it.
  const [choosing, setChoosing] = useState<{ provider: TrackerProvider; then?: () => void }>();
  // Says so when the step changes, but not when the retrospective first loads.
  const [shownPhase, setShownPhase] = useState(state?.phase);
  const [stepNotice, setStepNotice] = useState('');
  if (state && state.phase !== shownPhase) {
    setShownPhase(state.phase);
    if (shownPhase) setStepNotice(t('stepChanged', { step: text.phase(state.phase) }));
  }
  // The moment the cards are revealed, with the page open: they turn over,
  // one after the other as planning's do, and focus moves to the step's
  // heading if what had it went with the writing. Not on opening a board
  // that is past writing already.
  const groupSection = useRef<HTMLElement>(null);
  const groupHeading = useRef<HTMLHeadingElement>(null);
  useReveal(state ? state.phase !== 'write' : false, state ? id : undefined, groupSection, groupHeading);

  if (state === undefined) return <MeetingLoading />;

  if (state === null) {
    return (
      <div className="mx-auto max-w-md space-y-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">{t('notAvailable.title')}</h1>
        {inGuestPage ? (
          <p className="text-muted-foreground">{t('guests.gone', { ns: 'meeting' })}</p>
        ) : (
          <>
            <p className="text-muted-foreground">{t('notAvailable.description')}</p>
            <Button asChild variant="outline">
              <Link to="/retrospectives">{t('notAvailable.back')}</Link>
            </Button>
          </>
        )}
      </div>
    );
  }

  const base = `/api/retrospectives/${id}`;
  /** Sends an action to the server. The new state arrives over the WebSocket. */
  const send = async (method: 'POST' | 'DELETE', path: string, body?: object) =>
    setError(await errorMessage(api(method, `${base}/${path}`, body)));

  const { phase, columns } = state;
  /** Where action items go in a tracker, as people name it: "Project, Issue type". */
  const destinationName = (destination: NonNullable<RetroSendTarget['destination']>) =>
    destination.issueTypeName
      ? t('action.destination', { project: destination.projectName, issueType: destination.issueTypeName })
      : destination.projectName;
  // An archived retrospective can be looked at but not changed until it is restored.
  const readOnly = state.archived;
  // A guest writes, groups and votes, and leaves the rest to the members:
  // action items, sending them, the summary and the meeting itself.
  const guest = state.viewerIsGuest;
  const guestIds = new Set(state.guestIds);
  // Who the viewer is in the meeting: a guest by their guest id, a member by their user id.
  const viewerId = state.guestId ?? organisation?.user.id ?? '';
  const myName = state.participants.find((person) => person.userId === viewerId)?.name;
  // In a facilitated retrospective only the facilitator gets the controls that move the board.
  const facilitating = !readOnly && state.canFacilitate;
  const step = phase === 'discuss' ? undefined : phase;
  const writing = phase === 'write';
  const waiting = state.waitingToWrite;
  /** What to ask before moving on: the usual warning, or who has not written yet. */
  const stepWarning =
    step && writing && waiting > 0
      ? t('next.waiting', { count: waiting })
      : step && t(`next.${step}.effect`);
  const canMoveOn = facilitating && !!step && !state.async?.open;
  /**
   * Back and the next step. On a wide screen they sit beside the steps. On a
   * phone they come after the columns, so that writing is the first thing to
   * reach, and the next step is an outline button, so that the accent stays on
   * "Add". No "are you sure?": Back undoes a step, and what the next one does
   * is said beside it instead.
   */
  const stepButtons = (phone: boolean) => (
    <>
      {phase !== 'write' && (
        <Button variant="outline" onClick={() => send('POST', 'back', { from: phase })}>
          <Undo2 />
          {t(`back.${phase}`)}
        </Button>
      )}
      {step && !state.async?.open && (
        <Button variant={phone ? 'outline' : 'default'} onClick={() => send('POST', 'next', { from: phase })}>
          {t(`next.${step}.label`)}
        </Button>
      )}
    </>
  );
  const stepWarningClass = cn('text-muted-foreground', presenting ? 'text-base' : 'text-sm');
  /** A column's name and prompt, larger on a shared screen. */
  const columnHeading = cn(
    'flex items-start gap-2',
    // The dot stays level with the first line of the larger name.
    presenting ? 'text-xl font-semibold [&>span:first-child]:mt-2.5' : 'font-medium',
  );
  const columnPrompt = cn('text-fg-muted', presenting ? 'text-base' : 'text-sm');
  const groupName = (groupId: string) => {
    const index = state.groups.findIndex((group) => group.id === groupId);
    return state.groups[index]?.title || t('card.group', { number: index + 1 });
  };

  const moveCard = async (card: Card, target: string | 'new' | null) => {
    if (target === 'new') await send('POST', 'groups', { cardId: card.id });
    else await send('POST', `cards/${card.id}/group`, { groupId: target });
  };

  /** What can be voted on: each group, and each card that is not in one. */
  const items = [
    ...state.groups.map((group) => ({
      id: group.id,
      title: groupName(group.id),
      group,
      cards: state.cards.filter((card) => card.groupId === group.id),
    })),
    ...state.cards
      .filter((card) => !card.groupId)
      .map((card) => ({ id: card.id, title: card.text, group: undefined, cards: [card] })),
  ];
  const votesOn = (itemId: string) => state.totals?.[itemId] ?? 0;
  /** A column's name in the person's language, by its key. */
  const columnName = (key: string) => {
    const column = columns.find((entry) => entry.key === key);
    return column && text.column(column).name;
  };
  /** The cards of a group, each with the dot of the column it came from. */
  const cardLines = (cards: Card[]) => (
    <ul className="space-y-1 text-sm text-fg-secondary">
      {cards.map((card) => (
        <li key={card.id} className="flex items-start gap-2 wrap-anywhere">
          <ColumnDot colour={columnColour(columns, card.column)} name={columnName(card.column)} />
          <span className="min-w-0">{card.text}</span>
        </li>
      ))}
    </ul>
  );

  /**
   * A group's name, which anyone can change. While grouping it is a field to
   * fill in; while discussing it reads as the group's name, and only looks
   * like a field when it is pointed at or focused.
   */
  const groupTitle = (group: RetrospectiveState['groups'][number], quiet = false) =>
    readOnly ? (
      <p className="font-medium wrap-anywhere">{groupName(group.id)}</p>
    ) : (
      <Input
        // Keyed by title so that a change from someone else shows up.
        key={group.title}
        aria-label={t('group.groupTitle')}
        placeholder={t('group.namePlaceholder')}
        defaultValue={group.title}
        maxLength={100}
        className={cn(
          'font-medium',
          quiet &&
            '-mx-2 border-transparent bg-transparent px-2 hover:border-hairline focus-visible:border-hairline focus-visible:bg-field',
        )}
        onBlur={(event) => {
          if (event.target.value.trim() !== group.title) {
            void send('POST', `groups/${group.id}/title`, { title: event.target.value });
          }
        }}
      />
    );

  /** Sends to a tracker, asking where first if nobody has chosen yet. */
  const sendVia = (provider: TrackerProvider, path: string) => {
    const go = () => send('POST', path, { provider });
    if (state.sendTo.find((target) => target.provider === provider)?.destination) void go();
    else setChoosing({ provider, then: go });
  };

  const actionList = (actions: RetroAction[], removable: boolean) => (
    <ul className="divide-y overflow-hidden rounded-lg border bg-card">
      {actions.map((action) => (
        <ActionItem
          key={action.id}
          action={action}
          sendTo={readOnly ? [] : state.sendTo}
          onSend={(provider) => sendVia(provider, `actions/${action.id}/send`)}
          onDone={(done) => send('POST', `actions/${action.id}/done`, { done })}
          onRemove={removable && !readOnly && !guest ? () => send('DELETE', `actions/${action.id}`) : undefined}
          readOnly={readOnly || guest}
        />
      ))}
    </ul>
  );

  return (
    // Presenting takes the whole width of the screen.
    <div
      data-meeting="retrospective"
      data-layout={presenting ? 'wide' : undefined}
      className={cn(presenting && 'mx-auto max-w-7xl')}
    >
      <MeetingHeader
        type="retrospective"
        meeting={state}
        basePath={base}
        noun={t('noun')}
        deleteDescription={t('deleteDescription')}
        list={{ path: '/retrospectives', label: t('allRetrospectives') }}
        // Presenting, the timer is drawn large in the meeting instead.
        status={!readOnly && !presenting && <Timer kind="retrospective" id={id} canControl={state.canFacilitate} />}
        host={
          readOnly || guest
            ? undefined
            : {
                // Guests are never handed the role, so they are not offered.
                meeting: { ...state, participants: state.participants.filter((person) => !guestIds.has(person.userId)) },
                userId: viewerId,
              }
        }
        share={
          guest
            ? undefined
            : {
                path: `/retrospectives/${id}`,
                extra: state.canManageGuests && state.guestLinksAllowed && (
                  <GuestLink basePath={base} state={state} description={t('guests.description')} kept={t('guests.kept')} />
                ),
              }
        }
        // A guest can only take part: there is nothing in the menu for them.
        hideMenu={guest}
        actions={onLeave && <GuestLeave name={myName} onLeave={() => onLeave(state.name)} />}
      />

      <div className="mb-8 space-y-4">
        {presenting && !readOnly && (
          <div className="flex min-h-14 justify-end">
            <Timer kind="retrospective" id={id} canControl={state.canFacilitate} size="large" />
          </div>
        )}
        <div className="empty:hidden">
          {state.async && (
            <AsyncBanner
              meeting={state.async}
              progress={(person) =>
                person.done === 0
                  ? t('async.progressNone')
                  : t('async.progressCards', { count: person.done })
              }
              onSwitch={() => send('POST', 'mode', { mode: 'live' })}
              switchDescription={t('async.switchDescription')}
            >
              {!readOnly && state.async.open && state.async.mine && (
                <Button
                  variant={state.async.mine.finished ? 'outline' : 'default'}
                  aria-pressed={state.async.mine.finished}
                  onClick={() =>
                    send('POST', 'async/finished', { finished: !state.async!.mine!.finished })
                  }
                >
                  {state.async.mine.finished ? t('async.notFinished') : t('async.finish')}
                </Button>
              )}
            </AsyncBanner>
          )}
        </div>

        {/* The steps, and what moves the board on from this one, in one row:
            where the meeting is, then what comes next and what it does. */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <ol className="flex items-center gap-1 sm:gap-1.5" aria-label={t('steps')}>
              {RETRO_PHASES.map((entry, index) => {
                const current = entry === phase;
                const done = index < RETRO_PHASES.indexOf(phase);
                return (
                  <li key={entry} className="flex items-center gap-1 sm:gap-1.5">
                    {index > 0 && <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-muted max-sm:hidden" />}
                    <span
                      aria-current={current ? 'step' : undefined}
                      className={cn(
                        'inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 font-medium whitespace-nowrap',
                        presenting ? 'text-base' : 'text-sm',
                        current
                          ? 'border-meeting bg-meeting text-on-fill'
                          : done
                            ? 'border-hairline text-fg'
                            : 'border-transparent text-fg-muted',
                      )}
                    >
                      {done ? (
                        <Check aria-hidden className="size-4 text-success-text" />
                      ) : (
                        <span aria-hidden className="font-mono text-xs tabular-nums">
                          {index + 1}
                        </span>
                      )}
                      {text.phase(entry)}
                      {done && <span className="sr-only"> {t('stepDone')}</span>}
                    </span>
                  </li>
                );
              })}
            </ol>
            {facilitating && (
              <div className="flex flex-wrap gap-2 border-hairline pl-4 max-sm:hidden sm:border-l">
                {stepButtons(false)}
              </div>
            )}
          </div>
          {canMoveOn && <p className={cn(stepWarningClass, 'max-sm:hidden')}>{stepWarning}</p>}
          <p role="status" className="sr-only">
            {stepNotice}
          </p>
        </div>

        <ul className="flex flex-wrap gap-2" aria-label={t('participants')}>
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
                <AlertDescription>{t('reconnecting')}</AlertDescription>
              </Alert>
            )}
            <ErrorMessage>{error}</ErrorMessage>
          </div>
        )}
      </div>

      <div className="space-y-12">
        {state.previous && state.previous.actions.length > 0 && (
          <section aria-labelledby="previous-actions" className="space-y-3">
            <div>
              <h2 id="previous-actions" className="font-semibold">
                {t('previous.title', { name: state.previous.name })}
              </h2>
              <p className="text-sm text-muted-foreground">{t('previous.hint')}</p>
            </div>
            {actionList(state.previous.actions, false)}
          </section>
        )}

        {writing && (
          <section aria-labelledby="write-heading" className="space-y-4">
            <div>
              <h2 id="write-heading" className={cn('font-semibold', presenting && 'text-3xl')}>
                {t('write.title')}
              </h2>
              {/* On a shared screen, how many cards there are: the presenter's own stay hidden. */}
              <p className={cn('text-muted-foreground', presenting ? 'text-xl' : 'text-sm')} aria-live="polite">
                {presenting
                  ? t('present.written', { count: state.cards.length + state.hiddenCards })
                  : state.async?.open
                    ? t('write.hiddenAsync')
                    : state.facilitated
                      ? t('write.hiddenHosted')
                      : t('write.hidden')}
                {!presenting && state.hiddenCards > 0 && ` ${t('write.others', { count: state.hiddenCards })}`}
              </p>
            </div>
            <div className={columnGrid(columns.length)}>
              {columns.map((entry) => {
                const column = text.column(entry);
                const colour = columnColour(columns, column.key);
                return (
                  <div key={column.key} className="space-y-3 rounded-lg border p-3" style={columnStyle(colour)}>
                    <div>
                      <h3 className={columnHeading}>
                        <ColumnDot colour={colour} />
                        {column.name}
                      </h3>
                      {column.prompt && (
                        <p className={columnPrompt}>{column.prompt}</p>
                      )}
                    </div>
                    {!readOnly && !presenting && (
                      <InlineForm
                        // The column's name is right above, so the label is
                        // there for screen readers only.
                        className="[&>label]:sr-only"
                        label={t('write.addTo', { column: column.name })}
                        placeholder={t('write.placeholder')}
                        submitLabel={t('add')}
                        action={(text) =>
                          errorMessage(api('POST', `${base}/cards`, { column: column.key, text }))
                        }
                      />
                    )}
                    <ul hidden={presenting} className="space-y-2">
                      {state.cards
                        .filter((card) => card.column === column.key)
                        .map((card) => (
                          <CardView
                            key={card.id}
                            card={card}
                            columns={columns}
                            groups={[]}
                            canMove={false}
                            onMove={() => {}}
                            onRemove={readOnly ? undefined : () => send('DELETE', `cards/${card.id}`)}
                            onEdit={
                              readOnly
                                ? undefined
                                : (text) =>
                                    errorMessage(api('POST', `${base}/cards/${card.id}/text`, { text }))
                            }
                          />
                        ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {phase === 'group' && (
          <section ref={groupSection} aria-labelledby="group-heading" className="space-y-4">
            <div>
              <h2
                ref={groupHeading}
                id="group-heading"
                tabIndex={-1}
                className={cn('font-semibold outline-none', presenting && 'text-3xl')}
              >
                {t('group.title')}
              </h2>
              <p className="text-sm text-muted-foreground">{t('group.hint')}</p>
            </div>
            {state.groups.length > 0 && (
              <div className="grid items-start gap-4 md:grid-cols-2 lg:grid-cols-3">
                {state.groups.map((group) => (
                  <div key={group.id} className="space-y-3 rounded-xl border bg-muted/40 p-3">
                    {groupTitle(group)}
                    <ul className="space-y-2">
                      {state.cards
                        .filter((card) => card.groupId === group.id)
                        .map((card) => (
                          <CardView
                            key={card.id}
                            card={card}
                            columns={columns}
                            groups={state.groups}
                            canMove={!readOnly}
                            onMove={(target) => moveCard(card, target)}
                            showColumn
                            large={presenting}
                            turns
                          />
                        ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
            <div className={columnGrid(columns.length)}>
              {columns.map((entry) => {
                const column = text.column(entry);
                const colour = columnColour(columns, column.key);
                return (
                  <div key={column.key} className="space-y-3 rounded-lg border p-3" style={columnStyle(colour)}>
                    <div>
                      <h3 className={columnHeading}>
                        <ColumnDot colour={colour} />
                        {column.name}
                      </h3>
                      {column.prompt && (
                        <p className={columnPrompt}>{column.prompt}</p>
                      )}
                    </div>
                    <ul className="space-y-2">
                      {state.cards
                        .filter((card) => card.column === column.key && !card.groupId)
                        .map((card) => (
                          <CardView
                            key={card.id}
                            card={card}
                            columns={columns}
                            groups={state.groups}
                            canMove={!readOnly}
                            onMove={(target) => moveCard(card, target)}
                            large={presenting}
                            turns
                          />
                        ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {phase === 'vote' && (
          <section aria-labelledby="vote-heading" className="space-y-4">
            <div>
              <h2 id="vote-heading" className={cn('font-semibold', presenting && 'text-3xl')}>
                {t('vote.title')}
              </h2>
              <p className={cn('text-muted-foreground', presenting ? 'text-xl' : 'text-sm')} aria-live="polite">
                {presenting
                  ? t('present.voting')
                  : t('vote.status', { count: state.votesPerPerson, left: state.votesLeft })}
              </p>
            </div>
            <ul className="space-y-3">
              {items.map((item) => (
                <li key={item.id} className={cn('rounded-xl border bg-card p-4', presenting && 'p-5 text-lg')}>
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1 space-y-2">
                      {item.group ? (
                        <>
                          <p className="font-medium wrap-anywhere">{item.title}</p>
                          {cardLines(item.cards)}
                        </>
                      ) : (
                        <p className="flex items-start gap-2 wrap-anywhere">
                          <ColumnDot colour={columnColour(columns, item.cards[0]!.column)} name={columnName(item.cards[0]!.column)} />
                          <span className="min-w-0">{item.title}</span>
                        </p>
                      )}
                    </div>
                    {!readOnly && !presenting && (
                      <VoteButtons
                        mine={state.myVotes[item.id] ?? 0}
                        votesLeft={state.votesLeft}
                        label={item.title}
                        onChange={(count) => send('POST', 'vote', { targetId: item.id, count })}
                      />
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {phase === 'discuss' && (
          <>
            <section aria-labelledby="discuss-heading" className="space-y-4">
              <div>
                <h2 id="discuss-heading" className={cn('font-semibold', presenting && 'text-3xl')}>
                  {t('discuss.title')}
                </h2>
                <p className="text-sm text-muted-foreground">{t('discuss.hint')}</p>
              </div>
              <ul className="space-y-3">
                {[...items]
                  .sort((a, b) => votesOn(b.id) - votesOn(a.id))
                  .map((item) => (
                    <li key={item.id} className={cn('rounded-xl border bg-card p-4', presenting && 'p-5 text-lg')}>
                      <div className="flex items-start gap-3">
                        <div className="min-w-0 flex-1 space-y-2">
                          {item.group ? (
                            <>
                              {groupTitle(item.group, true)}
                              {cardLines(item.cards)}
                            </>
                          ) : (
                            <p className="flex items-start gap-2 wrap-anywhere">
                              <ColumnDot colour={columnColour(columns, item.cards[0]!.column)} name={columnName(item.cards[0]!.column)} />
                              <span className="min-w-0">{item.title}</span>
                            </p>
                          )}
                        </div>
                        <Badge variant="secondary" className="shrink-0">
                          {t('votes.count', { count: votesOn(item.id) })}
                        </Badge>
                      </div>
                    </li>
                  ))}
              </ul>
            </section>

            <section aria-labelledby="actions-heading" className="space-y-4">
              <h2 id="actions-heading" className="font-semibold">
                {t('action.title')}
              </h2>
              {state.actions.length > 0 && actionList(state.actions, true)}
              {/* Only for those who can send: the trackers connected with write access. */}
              {!readOnly && state.sendTo.length > 0 && state.actions.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {state.sendTo.map((target) => (
                    <div key={target.provider} className="flex items-center gap-1">
                      {state.actions.some((action) => !action.done && !action.sent) && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => sendVia(target.provider, 'send-all')}
                        >
                          {t('action.sendAll', { tracker: trackerNames[target.provider] })}
                        </Button>
                      )}
                      {target.destination && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('action.changeDestination', {
                            tracker: trackerNames[target.provider],
                            destination: destinationName(target.destination),
                          })}
                          title={t('action.sentTo', { destination: destinationName(target.destination) })}
                          onClick={() => setChoosing({ provider: target.provider })}
                        >
                          <Settings2 />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {!readOnly && !guest && (
                <Form
                  className="grid max-w-xl gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto] sm:items-end"
                  submitLabel={t('add')}
                  action={(values) =>
                    errorMessage(
                      api('POST', `${base}/actions`, {
                        title: values.title,
                        ownerId: values.ownerId || null,
                      }),
                    )
                  }
                >
                  <div className="space-y-2">
                    <Label htmlFor="action-title">{t('action.new')}</Label>
                    <Input
                      id="action-title"
                      name="title"
                      required
                      maxLength={200}
                      placeholder={t('action.placeholder')}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="action-owner">{t('owner')}</Label>
                    <NativeSelect id="action-owner" name="ownerId" className="w-full">
                      <option value="">{t('noOwner')}</option>
                      {members.map((member) => (
                        <option key={member.userId} value={member.userId}>
                          {member.user.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                </Form>

              )}
            </section>

            {/* The summary is the members', to keep and share. */}
            {!guest && (
              <RetrospectiveSummary
                id={id}
                version={JSON.stringify([state.name, state.totals, state.groups, state.cards, state.actions])}
              />
            )}
          </>
        )}

        {facilitating && (
          <div className="space-y-2 sm:hidden">
            <div className="flex flex-wrap items-center gap-2">
              {stepButtons(true)}
              {canMoveOn && writing && (
                <span className="text-sm text-muted-foreground" aria-live="polite">
                  {t('write.progress', { done: state.participants.length - waiting, total: state.participants.length })}
                </span>
              )}
            </div>
            {canMoveOn && <p className={stepWarningClass}>{stepWarning}</p>}
          </div>
        )}
      </div>
      {choosing && state.sendTo.find((target) => target.provider === choosing.provider) && (
        <ChooseDestination
          target={state.sendTo.find((target) => target.provider === choosing.provider)!}
          base={base}
          onClose={() => setChoosing(undefined)}
          onChosen={() => {
            setChoosing(undefined);
            choosing.then?.();
          }}
        />
      )}
    </div>
  );
}
