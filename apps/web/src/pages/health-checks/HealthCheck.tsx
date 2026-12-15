import {
  healthVerdict,
  HEALTH_RATINGS,
  HEALTH_TRENDS,
  MAX_HEALTH_AREA_NAME_LENGTH,
  MAX_HEALTH_AREA_TEXT_LENGTH,
  MAX_HEALTH_NOTES_LENGTH,
  SESSION_DELETED_CLOSE_CODE,
  type HealthAreaResult,
  type HealthAreaState,
  type HealthCheckState,
  type HealthRating,
  type HealthTrend,
  type MeetingActionsState,
  type MeetingGuestState,
  type TrackerProvider,
} from '@openscrum/shared';
import { ArrowLeft, ArrowRight, Check, ClipboardList, Minus, TrendingDown, TrendingUp, X } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { GuestLeave, GuestLink, GuestMark } from '@/components/GuestLink';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useKeepFocus, useLiveSocket, useStoryAnnouncement } from '@/lib/live-socket';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '../../api.ts';
import { initials, OrganisationContext } from '../../organisation.ts';
import { Button, ConfirmButton, ErrorMessage, Form, PageTitle } from '../../ui.tsx';
import { ActionItemRow } from '../actions/ActionItemRow.tsx';
import { NewItemFields } from '../actions/NewItemFields.tsx';
import { RemoveButton, SendAll, SendControls } from '../actions/Sending.tsx';
import { ActionListLink, TeamActions } from '../actions/TeamActions.tsx';
import { BackToMeeting, MeetingHeader, MeetingLoading } from '../meeting/MeetingHeader.tsx';
import { AsyncBanner, useAsyncStart } from '../retrospectives/AsyncMeeting.tsx';
import { ChooseDestination } from '../retrospectives/ChooseDestination.tsx';
import { usePresenting } from '../meeting/presenting.ts';
import { ScheduleNext } from '../../components/ScheduleNext.tsx';
import { useReveal } from '../meeting/reveal.ts';
import { Spread, Verdict, ratingChosenStyle, ratingStyle } from './HealthBits.tsx';
import { HealthCheckSummary } from './HealthCheckSummary.tsx';
import { useHealthText } from './useHealthText.ts';

/**
 * Keeps the health check's state up to date over a WebSocket, reconnecting if
 * the connection drops. `state` is undefined while loading and null if it
 * cannot be opened. If someone deletes the health check, goes back to the
 * list and says so.
 */
function useHealthCheck(id: string) {
  const { t } = useTranslation('health-checks');
  const navigate = useNavigate();
  return useLiveSocket<HealthCheckState & MeetingGuestState & MeetingActionsState>(
    `/ws/health-checks/${id}`,
    `/api/health-checks/${id}`,
    (event) => {
      if (event.code !== SESSION_DELETED_CLOSE_CODE) return false;
      navigate('/health-checks', {
        replace: true,
        state: { notice: t('deleted') },
      });
      return true;
    },
  );
}

const trendIcon: Record<HealthTrend, typeof TrendingUp> = {
  better: TrendingUp,
  same: ArrowRight,
  worse: TrendingDown,
};

/**
 * One choice of a group of radio buttons, drawn as a button. The real radio
 * stays for keyboards and screen readers. The chosen one is filled and
 * ticked, so it shows without its colour.
 */
function Choice({
  name,
  label,
  checked,
  onChoose,
  className = 'border-hairline hover:bg-raised',
  checkedClassName = 'border-fg bg-raised text-fg',
  children,
}: {
  name: string;
  label: string;
  checked: boolean;
  onChoose: () => void;
  /** How it looks before it is chosen. */
  className?: string;
  /** How it looks once chosen. */
  checkedClassName?: string;
  children?: React.ReactNode;
}) {
  return (
    <label className="relative block cursor-pointer">
      <input
        type="radio"
        name={name}
        className="peer sr-only"
        checked={checked}
        onChange={onChoose}
      />
      <span
        className={cn(
          'flex min-h-12 items-center justify-center gap-2 rounded-md border px-3 text-sm font-medium transition-colors duration-100 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring',
          checked ? checkedClassName : className,
        )}
      >
        {checked ? <Check aria-hidden className="size-4" /> : children}
        {label}
      </span>
    </label>
  );
}

/** Voting on one area: how it feels, and optionally which way it is heading. */
function AreaVote({
  area,
  onVote,
}: {
  area: HealthAreaState;
  onVote: (rating: HealthRating, trend: HealthTrend | null) => void;
}) {
  const { t } = useTranslation('health-checks');
  const text = useHealthText();
  const shown = text.area(area);
  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-xl font-semibold text-balance">{shown.name}</h3>
        <dl className="mt-3 space-y-2 text-sm">
          {shown.green && (
            <div>
              <dt className="font-medium text-success-text">{t('voting.greenLooksLike')}</dt>
              <dd className="text-fg-secondary">{shown.green}</dd>
            </div>
          )}
          {shown.red && (
            <div>
              <dt className="font-medium text-danger-text">{t('voting.redLooksLike')}</dt>
              <dd className="text-fg-secondary">{shown.red}</dd>
            </div>
          )}
        </dl>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('voting.question', { area: shown.name })}</legend>
        <div className="grid grid-cols-3 gap-2">
          {HEALTH_RATINGS.map((rating) => (
            <Choice
              key={rating}
              name={`rating-${area.id}`}
              label={text.rating(rating)}
              checked={area.myRating === rating}
              onChoose={() => onVote(rating, area.myTrend)}
              // Tinted from the start, so the colours mean something before anyone votes.
              className={cn(ratingStyle[rating], 'hover:border-current')}
              checkedClassName={ratingChosenStyle[rating]}
            />
          ))}
        </div>
      </fieldset>

      {/* A trend goes with a rating, so it is offered once there is one. */}
      {area.myRating && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('voting.heading')}</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Choice
              name={`trend-${area.id}`}
              label={t('trends.none')}
              checked={area.myTrend === null}
              onChoose={() => onVote(area.myRating!, null)}
            >
              <Minus aria-hidden className="size-4" />
            </Choice>
            {HEALTH_TRENDS.map((trend) => {
              const Icon = trendIcon[trend];
              return (
                <Choice
                  key={trend}
                  name={`trend-${area.id}`}
                  label={text.trend(trend)}
                  checked={area.myTrend === trend}
                  onChoose={() => onVote(area.myRating!, trend)}
                >
                  <Icon aria-hidden className="size-4" />
                </Choice>
              );
            })}
          </div>
        </fieldset>
      )}
    </div>
  );
}

/**
 * The verdict on an area, large: a tile in the colour that best stands for
 * its votes, with that colour written in it, so that colour is never the
 * only sign. Dashed when nobody voted on it.
 */
function VerdictTile({ result, large }: { result: HealthAreaResult | null; large: boolean }) {
  const text = useHealthText();
  const verdict = result && healthVerdict(result.ratings);
  return (
    <div
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center rounded-lg border font-semibold',
        large ? 'size-32 rounded-xl text-2xl' : 'size-20',
        verdict ? ratingChosenStyle[verdict] : 'border-dashed border-fg-muted text-fg-muted',
      )}
    >
      {verdict ? text.rating(verdict) : '–'}
    </div>
  );
}

/** Notes on the area. Shows what the team has saved until you start typing. */
function Notes({
  saved,
  onSave,
  readOnly,
}: {
  saved: string;
  onSave: (notes: string) => Promise<void>;
  /** An archived health check's notes can be read but not changed. */
  readOnly: boolean;
}) {
  const { t } = useTranslation('health-checks');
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
        aria-label={t('notes.label')}
        placeholder={t('notes.placeholder')}
        maxLength={MAX_HEALTH_NOTES_LENGTH}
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

export function HealthCheck({
  onLeave,
}: {
  /** For a guest: leaves the health check, which the guest's page then says. */
  onLeave?: (name: string) => void;
} = {}) {
  const { t } = useTranslation('health-checks');
  const text = useHealthText();
  const id = useParams().id!;
  // A guest opens the health check at /guest/health-checks/:id, outside the
  // app, where there is no organisation.
  const inGuestPage = useLocation().pathname.startsWith('/guest/');
  const organisation = useContext(OrganisationContext);
  const { state, connected } = useHealthCheck(id);
  const [error, setError] = useState<string>();
  // Choosing where in a tracker action items go; `then` is the send that was waiting for it.
  const [choosing, setChoosing] = useState<{ provider: TrackerProvider; then?: () => void }>();
  const [showSummary, setShowSummary] = useState(false);
  // The area shown on a phone while voting; wider screens show them all.
  const [voteIndex, setVoteIndex] = useState(0);
  // On a shared screen: the areas and results large, without the presenter's own votes.
  const presenting = usePresenting();
  const setupAsync = useAsyncStart();
  useKeepFocus(state);

  const currentAreaId = state?.currentAreaId;
  useEffect(() => setError(undefined), [currentAreaId]);
  const discussed = state?.areas.find((area) => area.id === currentAreaId);
  const announcement = useStoryAnnouncement(
    state !== undefined && state !== null,
    currentAreaId,
    discussed && text.area(discussed).name,
    t('discuss.announce'),
  );
  // The reveal, when it happens with the page open: the areas' results tip
  // into place, most red first, and the first area's verdict settles and
  // takes the focus.
  const revealRoot = useRef<HTMLDivElement>(null);
  const areaHeading = useRef<HTMLHeadingElement>(null);
  const announceReveal = useReveal(state?.phase === 'discuss', state ? id : undefined, revealRoot, areaHeading);

  if (state === undefined) return <MeetingLoading />;

  if (state === null) {
    return (
      <div className="mx-auto max-w-md space-y-4 py-16 text-center">
        <PageTitle title={t('notAvailable.title')} />
        <h1 className="text-2xl font-semibold tracking-tight">{t('notAvailable.title')}</h1>
        {inGuestPage ? (
          <p className="text-muted-foreground">{t('guests.gone', { ns: 'meeting' })}</p>
        ) : (
          <>
            <p className="text-muted-foreground">{t('notAvailable.description')}</p>
            <Button asChild variant="outline">
              <Link to="/health-checks">{t('notAvailable.back')}</Link>
            </Button>
          </>
        )}
      </div>
    );
  }

  const base = `/api/health-checks/${id}`;
  /** Sends an action to the server. The new state arrives over the WebSocket. */
  const send = async (method: 'POST' | 'DELETE', path: string, body?: object) => {
    setError(await errorMessage(api(method, `${base}/${path}`, body)));
  };

  // An archived health check can be looked at but not changed until it is restored.
  const readOnly = state.archived;
  // A guest rates the areas, writes the notes and adds action items, and
  // leaves changing and sending the items, the team's other items, the
  // summary and the health check itself to the members.
  const guest = state.viewerIsGuest;
  const actionsReadOnly = readOnly || guest;
  /** Sends to a tracker, asking where first if nobody has chosen yet. */
  const sendVia = (provider: TrackerProvider, path: string) => {
    const go = () => send('POST', path, { provider });
    if (state.sendTo.find((target) => target.provider === provider)?.destination) void go();
    else setChoosing({ provider, then: go });
  };
  const guestIds = new Set(state.guestIds);
  // Who the viewer is in the meeting: a guest by their guest id, a member by their user id.
  const viewerId = state.guestId ?? organisation?.user.id ?? '';
  const myName = state.participants.find((person) => person.userId === viewerId)?.name;
  // In a facilitated health check only the facilitator gets the controls that
  // move it on; everyone else does not see them.
  const facilitating = !readOnly && state.canFacilitate;
  const current = state.areas.find((area) => area.id === state.currentAreaId);
  const voted = state.areas.filter((area) => area.myRating !== null).length;
  const last = Math.min(voteIndex, state.areas.length - 1);
  const shownCurrent = current ? text.area(current) : undefined;
  /** The name of the area an action item is about, in the person's language. */
  const shownAreaName = (areaId: string | null) => {
    const area = state.areas.find((entry) => entry.id === areaId);
    return area ? text.area(area).name : t('discuss.noArea');
  };
  const currentVerdict = current?.result ? healthVerdict(current.result.ratings) : null;
  // Setting up and voting read as one column, centred at the width the
  // stand-up uses too. Discussing has the list of areas beside it, and
  // presenting takes the whole width.
  const column = state.phase === 'setup' || (state.phase === 'voting' && !presenting);

  return (
    // Presenting takes the whole width of the screen.
    <div
      data-meeting="health-check"
      data-layout={presenting ? 'wide' : undefined}
      className={cn(presenting && 'mx-auto max-w-7xl')}
    >
      <MeetingHeader
        type="health-check"
        meeting={state}
        basePath={base}
        noun={t('noun')}
        deleteDescription={t('deleteDescription')}
        list={{ path: '/health-checks', label: t('allHealthChecks') }}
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
          state.phase === 'discuss' && !guest
            ? {
                shown: showSummary,
                onToggle: () => setShowSummary(!showSummary),
                label: showSummary ? t('summary.back') : t('summary.button'),
                icon: ClipboardList,
              }
            : undefined
        }
        share={
          guest
            ? undefined
            : {
                path: `/health-checks/${id}`,
                extra: state.canManageGuests && state.guestLinksAllowed && !state.async?.open && (
                  <GuestLink basePath={base} state={state} description={t('guests.description')} kept={t('guests.kept')} />
                ),
              }
        }
        // A guest can only take part: there is nothing in the menu for them.
        hideMenu={guest}
        actions={onLeave && <GuestLeave name={myName} onLeave={() => onLeave(state.name)} />}
      />

      <div className={cn(column && 'mx-auto max-w-3xl')}>
      <div className="mb-8 space-y-4">
        {state.async && (
          <AsyncBanner
            meeting={state.async}
            progress={(person) => t('async.progress', { done: person.done, total: person.total ?? 0 })}
            onSwitch={() => send('POST', 'mode', { mode: 'live' })}
            switchDescription={t('async.switchDescription')}
          >
            {state.async.open && (
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {t('async.completion', {
                  completed: state.async.completedCount,
                  count: state.async.expectedCount,
                })}
              </p>
            )}
          </AsyncBanner>
        )}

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

      {state.phase === 'setup' && (
        <section aria-labelledby="areas-heading" className="space-y-6">
          <div className="space-y-1">
            <h2 id="areas-heading" className="text-xl font-semibold">
              {t('setup.title')}
            </h2>
            <p className="text-muted-foreground">
              {state.canSetUp && !readOnly ? t('setup.introSetUp') : t('setup.introWaiting')}
            </p>
          </div>
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {state.areas.map((entry) => {
              const area = text.area(entry);
              return (
                <li key={area.id} className="flex items-start gap-2 p-3 sm:px-4">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="font-medium wrap-anywhere">{area.name}</p>
                    {area.green && (
                      <p className="text-sm text-muted-foreground">{t('setup.green', { text: area.green })}</p>
                    )}
                    {area.red && <p className="text-sm text-muted-foreground">{t('setup.red', { text: area.red })}</p>}
                  </div>
                  {state.canSetUp && !readOnly && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('setup.remove', { name: area.name })}
                      onClick={() => send('DELETE', `areas/${area.id}`)}
                    >
                      <X />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {state.canSetUp && !readOnly && (
            <>
              <Form
                className="max-w-xl space-y-3"
                submitLabel={t('setup.addArea')}
                action={(values) =>
                  errorMessage(
                    api('POST', `${base}/areas`, {
                      name: values.name,
                      green: values.green,
                      red: values.red,
                    }),
                  )
                }
              >
                <div className="space-y-2">
                  <Label htmlFor="area-name">{t('setup.newArea')}</Label>
                  <Input
                    id="area-name"
                    name="name"
                    required
                    maxLength={MAX_HEALTH_AREA_NAME_LENGTH}
                    placeholder={t('setup.newAreaPlaceholder')}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="area-green">{t('setup.greenLabel')}</Label>
                  <Input id="area-green" name="green" maxLength={MAX_HEALTH_AREA_TEXT_LENGTH} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="area-red">{t('setup.redLabel')}</Label>
                  <Input id="area-red" name="red" maxLength={MAX_HEALTH_AREA_TEXT_LENGTH} />
                </div>
              </Form>
              {state.areas.length > 0 && (
                <div className="space-y-3">
                  {setupAsync.fields}
                  <Button
                    disabled={!setupAsync.valid}
                    onClick={() => send('POST', 'start', setupAsync.body)}
                  >
                    {t('setup.startVoting')}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {state.phase === 'voting' && (
        <section aria-labelledby="vote-heading" className="flex flex-col gap-6">
          {/* Presenting, Reveal comes straight after this, above the areas. */}
          <div className={cn('space-y-1', presenting && 'order-first')}>
            <h2 id="vote-heading" className={cn('font-semibold', presenting ? 'text-4xl' : 'text-xl')}>
              {readOnly ? t('voting.titleReadOnly') : t('voting.titleVote')}
            </h2>
            <p aria-live="polite" className={cn('text-muted-foreground', presenting && 'text-xl')}>
              {readOnly
                ? t('voting.notRevealed')
                : presenting
                  ? `${t('voting.voters', { count: state.voters })} ${state.async?.open ? t('voting.secretAsync') : t('voting.secret')}`
                  : `${t('voting.progress', { voted, total: state.areas.length })} ${t('voting.voters', { count: state.voters })} ${state.async?.open ? t('voting.secretAsync') : t('voting.secret')}`}
            </p>
          </div>

          {presenting && !readOnly && (
            <ol className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {state.areas.map((entry) => {
                const area = text.area(entry);
                return (
                  <li key={area.id} className="space-y-2 rounded-xl border bg-card p-5">
                    <h3 className="text-2xl font-semibold text-balance wrap-anywhere">{area.name}</h3>
                    {area.green && (
                      <p className="text-fg-secondary">
                        <span className="font-medium text-success-text">{t('discuss.green')}</span> {area.green}
                      </p>
                    )}
                    {area.red && (
                      <p className="text-fg-secondary">
                        <span className="font-medium text-danger-text">{t('discuss.red')}</span> {area.red}
                      </p>
                    )}
                  </li>
                );
              })}
            </ol>
          )}

          {!readOnly && (
            <>
              <ol hidden={presenting} className="space-y-6">
                {state.areas.map((area, index) => (
                  // On a phone only the area being voted on is shown; wider
                  // screens show them all, one after the other.
                  <li
                    key={area.id}
                    className={cn(
                      'rounded-xl border bg-card p-5 sm:block sm:p-7',
                      index === last ? 'block' : 'hidden',
                    )}
                  >
                    <AreaVote
                      area={area}
                      onVote={(rating, trend) =>
                        send('POST', 'votes', { areaId: area.id, rating, trend })
                      }
                    />
                  </li>
                ))}
              </ol>
              {/* Where you are among the areas sits between the buttons that move through them. */}
              <nav
                hidden={presenting}
                aria-label={t('discuss.areas')}
                className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 sm:hidden"
              >
                <Button
                  variant="outline"
                  disabled={last === 0}
                  onClick={() => setVoteIndex(last - 1)}
                >
                  <ArrowLeft />
                  {t('voting.previous')}
                </Button>
                <p className="text-center text-sm text-muted-foreground tabular-nums">
                  {t('voting.areaOf', { number: last + 1, total: state.areas.length })}
                </p>
                {last < state.areas.length - 1 && (
                  <Button variant="outline" onClick={() => setVoteIndex(last + 1)}>
                    {t('voting.next')}
                    <ArrowRight />
                  </Button>
                )}
              </nav>
              {facilitating && !state.async?.open && (
                <div className={cn('space-y-2', presenting && 'order-first')}>
                  <ConfirmButton
                    variant="default"
                    size={presenting ? 'lg' : 'default'}
                    className={cn(presenting && 'h-12 px-6 text-base')}
                    title={t('voting.revealTitle')}
                    description={t('voting.revealConfirm')}
                    confirmLabel={t('voting.reveal')}
                    onConfirm={() => send('POST', 'reveal')}
                  >
                    {t('voting.reveal')}
                  </ConfirmButton>
                  <p className="text-sm text-muted-foreground">
                    {t('voting.revealDescription')}
                  </p>
                </div>
              )}
            </>
          )}
        </section>
      )}
      </div>

      {state.phase === 'discuss' &&
        (showSummary ? (
          <>
            <BackToMeeting label={t('summary.back')} onClick={() => setShowSummary(false)} />
            <HealthCheckSummary
              id={id}
              // Anything the summary shows changes this, so it is fetched again.
              version={JSON.stringify([state.name, state.areas, state.actions])}
            />
          </>
        ) : (
          // The area being discussed leads; the list of areas supports it,
          // to its left on a wide screen, where planning keeps its queue of
          // stories, and after it on a narrow one.
          <div
            ref={revealRoot}
            className={cn(
              'grid items-start gap-x-10 gap-y-12',
              presenting ? 'lg:grid-cols-[26rem_minmax(0,1fr)]' : 'lg:grid-cols-[22rem_minmax(0,1fr)]',
            )}
          >
            <section aria-labelledby="current-area" className="rounded-xl border bg-card p-5 sm:p-7">
              <p role="status" className="sr-only">
                {announcement}
              </p>
              <p role="status" className="sr-only">
                {announceReveal && shownCurrent
                  ? `${t('reveal.revealed')} ${t('reveal.verdict', {
                      area: shownCurrent.name,
                      rating: currentVerdict ? text.rating(currentVerdict) : t('noVotes'),
                    })}`
                  : ''}
              </p>
              {!current || !shownCurrent ? (
                <p id="current-area" className="text-muted-foreground">
                  {t('discuss.choose')}
                </p>
              ) : (
                <div className="space-y-8">
                  <div className="space-y-3">
                    <div data-reveal="verdict" className="space-y-3">
                      <div className="flex items-center gap-4 sm:gap-5">
                        <VerdictTile result={current.result} large={presenting} />
                        <h2
                          ref={areaHeading}
                          id="current-area"
                          tabIndex={-1}
                          className={cn(
                            'min-w-0 font-semibold text-balance wrap-anywhere outline-none',
                            presenting ? 'text-5xl leading-tight' : 'text-2xl',
                          )}
                        >
                          {shownCurrent.name}
                          {currentVerdict && <span className="sr-only">: {text.rating(currentVerdict)}</span>}
                        </h2>
                      </div>
                      {current.result && (
                        <Spread result={current.result} className={cn(presenting && '[&_p]:text-xl')} />
                      )}
                      {/* Last time settles with this time's verdict, never before it. */}
                      {current.previous && state.previousCheck && (
                        <div className="rounded-lg bg-muted/50 p-3">
                          <p className="mb-1 text-sm font-medium">
                            {t('lastTimeNamed', { name: state.previousCheck.name })}
                          </p>
                          <Spread result={current.previous} />
                        </div>
                      )}
                    </div>
                    <dl className="space-y-1 text-sm text-muted-foreground">
                      {shownCurrent.green && (
                        <div>
                          <dt className="inline font-medium">{t('discuss.green')} </dt>
                          <dd className="inline">{shownCurrent.green}</dd>
                        </div>
                      )}
                      {shownCurrent.red && (
                        <div>
                          <dt className="inline font-medium">{t('discuss.red')} </dt>
                          <dd className="inline">{shownCurrent.red}</dd>
                        </div>
                      )}
                    </dl>
                  </div>

                  {/* Keyed by area, so a draft never carries over to the next one.
                      The key differs from the action form's below: siblings with
                      the same key make React keep old copies on every change. */}
                  <section key={`notes-${current.id}`} aria-labelledby="notes-heading" className="space-y-3">
                    <h3 id="notes-heading" className="font-semibold">
                      {t('notes.title')}
                    </h3>
                    <Notes
                      readOnly={readOnly}
                      saved={current.notes}
                      onSave={async (notes) =>
                        setError(
                          await errorMessage(
                            api('POST', `${base}/areas/${current.id}/notes`, { notes }),
                          ),
                        )
                      }
                    />
                  </section>

                  {/* A guest adds items too, and leaves who owns them to the members. */}
                  {!readOnly && (
                    <Form
                      key={`action-${current.id}`}
                      className={cn(
                        'grid gap-3 sm:items-end',
                        guest
                          ? 'sm:grid-cols-[minmax(0,1fr)_auto]'
                          : 'sm:grid-cols-[minmax(0,1fr)_12rem_10rem_auto]',
                      )}
                      submitLabel={t('add')}
                      action={(values) =>
                        errorMessage(
                          api('POST', `${base}/areas/${current.id}/actions`, {
                            title: values.title,
                            ...(!guest && { ownerId: values.ownerId || null, dueOn: values.dueOn || null }),
                          }),
                        )
                      }
                    >
                      <div className="space-y-2">
                        <Label htmlFor="action-title">{t('discuss.newAction', { area: shownCurrent.name })}</Label>
                        <Input
                          id="action-title"
                          name="title"
                          required
                          maxLength={300}
                          placeholder={t('discuss.actionPlaceholder')}
                        />
                      </div>
                      {!guest && <NewItemFields id="action" owners={state.actionOwners} />}
                    </Form>
                  )}
                </div>
              )}
            </section>

            <div className="space-y-10 lg:order-first">
              <section aria-labelledby="areas-list-heading" className="space-y-3">
                <h2 id="areas-list-heading" className="font-semibold">
                  {t('discuss.areas')}
                </h2>
                <p className="text-sm text-muted-foreground">{t('discuss.areasHint')}</p>
                <ol className={cn('divide-y overflow-hidden rounded-lg border bg-card', presenting && 'text-lg')}>
                  {state.areas.map((entry) => {
                    const area = text.area(entry);
                    const selected = area.id === state.currentAreaId;
                    const content = (
                      <>
                        <span className="flex items-center justify-between gap-2">
                          <span className={cn('font-medium wrap-anywhere', selected && 'font-semibold text-fg')}>
                            {area.name}
                            {selected && <span className="sr-only"> {t('discuss.beingDiscussed')}</span>}
                          </span>
                          {area.result && <Verdict result={area.result} />}
                        </span>
                        {area.result && <Spread result={area.result} className="mt-1.5" />}
                        {area.previous && (
                          <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                            {t('lastTimeShort')} <Verdict result={area.previous} />
                          </span>
                        )}
                      </>
                    );
                    return (
                      // The area being discussed is marked in neutral, not the
                      // health check's green, which would read as a rating.
                      <li
                        key={area.id}
                        data-reveal="row"
                        className={cn(selected && 'bg-raised shadow-[inset_2px_0_0_var(--fg)]')}
                      >
                        {facilitating ? (
                          <button
                            type="button"
                            aria-current={selected ? 'true' : undefined}
                            className="block min-h-12 w-full px-3 py-2.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                            onClick={() => send('POST', 'current-area', { areaId: area.id })}
                          >
                            {content}
                          </button>
                        ) : (
                          <div className="px-3 py-2.5">{content}</div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </section>

              <section aria-labelledby="actions-heading" className="space-y-3">
                <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
                  <h2 id="actions-heading" className="font-semibold">
                    {t('discuss.actions')}
                  </h2>
                  {/* The team's whole list is the members'. */}
                  {!guest && <ActionListLink teamId={state.teamId} />}
                </div>
                {state.actionItems.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('discuss.noActions')}</p>
                ) : (
                  <ul className="divide-y overflow-hidden rounded-lg border bg-card">
                    {state.actionItems.map((item) => (
                      <ActionItemRow
                        key={item.id}
                        item={item}
                        owners={state.actionOwners}
                        canChange={!actionsReadOnly}
                        detail={shownAreaName(state.actions.find((entry) => entry.id === item.id)?.areaId ?? null)}
                        onError={setError}
                      >
                        {!actionsReadOnly && (
                          <>
                            <SendControls
                              item={item}
                              sendTo={state.sendTo}
                              onSend={(provider) => sendVia(provider, `actions/${item.id}/send`)}
                            />
                            <RemoveButton title={item.title} onRemove={() => send('DELETE', `actions/${item.id}`)} />
                          </>
                        )}
                        {actionsReadOnly && item.sent && <SendControls item={item} sendTo={[]} onSend={() => {}} />}
                      </ActionItemRow>
                    ))}
                  </ul>
                )}
                {!actionsReadOnly && (
                  <SendAll
                    sendTo={state.sendTo}
                    items={state.actionItems}
                    onSendAll={(provider) => sendVia(provider, 'send-all')}
                    onChangeDestination={(provider) => setChoosing({ provider })}
                  />
                )}
              </section>

              {/* Everything the team still has to do, from its other meetings. */}
              <TeamActions state={state} canChange={!actionsReadOnly} onError={setError} />
            </div>
          </div>
        ))}
      {/* At the end, the members can schedule the next one. */}
      {state.phase === 'discuss' && !showSummary && !guest && !presenting && (
        <ScheduleNext kind="health-check" meetingId={id} meetingName={state.name} seriesId={state.seriesId} />
      )}
      {/* Where action items go is the organisation's choice, the same as for retrospectives. */}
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
