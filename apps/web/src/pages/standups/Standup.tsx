import {
  SESSION_DELETED_CLOSE_CODE,
  STANDUP_ORDERS,
  type StandupIssue,
  type StandupIssuesState,
  type StandupOrder,
  type StandupPerson,
  type StandupState,
} from '@openscrum/shared';
import { ArrowRight, CircleStop, ClipboardList, HelpCircle, Mic, Play, Shuffle } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useKeepFocus, useLiveSocket, useStoryAnnouncement } from '@/lib/live-socket';
import { useYourTurnNotification } from '@/lib/desktop-notifications';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '../../api.ts';
import { initials, useOrganisation } from '../../organisation.ts';
import { Button, ErrorMessage, PageTitle } from '../../ui.tsx';
import { BackToMeeting, MeetingHeader, MeetingLoading } from '../meeting/MeetingHeader.tsx';
import { usePresenting } from '../meeting/presenting.ts';
import { ParticipantTiles } from '../meeting/stage/ParticipantTiles.tsx';
import { progressCount, StageProgress } from '../meeting/stage/StageProgress.tsx';
import { Timer } from '../meeting/Timer.tsx';
import { StandupBlockers } from './StandupBlockers.tsx';
import { StandupPersonCard } from './StandupPerson.tsx';
import { StandupQuestions } from './StandupQuestions.tsx';
import { StandupSummary } from './StandupSummary.tsx';
import { useStandupText } from './useStandupText.ts';

/** How often each person's issues are asked for again. The server keeps them for about this long. */
const ISSUES_REFRESH_MS = 60_000;

/**
 * Keeps one day of the stand-up up to date over a WebSocket, reconnecting if
 * the connection drops. `state` is undefined while loading and null if it
 * cannot be opened. If someone deletes the stand-up, goes back to the list
 * and says so.
 */
function useStandup(id: string, day: string | undefined) {
  const { t } = useTranslation('standups');
  const navigate = useNavigate();
  const query = day ? `?day=${day}` : '';
  return useLiveSocket<StandupState>(
    `/ws/standups/${id}${query}`,
    `/api/standups/${id}${query}`,
    (event) => {
      if (event.code !== SESSION_DELETED_CLOSE_CODE) return false;
      navigate('/standups', {
        replace: true,
        state: { notice: t('deleted') },
      });
      return true;
    },
  );
}

/**
 * The stand-up on a shared screen. Before the round: the day, who is here and
 * how many have written their update, with Start for whoever may run it.
 * During it, whoever is speaking fills the screen: their name, their answers
 * and blockers, and the issues they are working on, with the queue of who is
 * next small along the bottom. Boxes to write in stay off the shared screen.
 */
function SpeakerStage({
  state,
  speaker,
  facilitating,
  issuesOf,
  wrote,
  timer,
  onStart,
  onNext,
  onStop,
}: {
  state: StandupState;
  speaker: StandupPerson | undefined;
  facilitating: boolean;
  /** A person's issues in progress in the tracker; undefined without a connection, or on a day that is over. */
  issuesOf: (userId: string) => StandupIssue[] | undefined;
  /** Whether someone has written their update. */
  wrote: (userId: string) => boolean;
  timer: ReactNode;
  onStart: () => void;
  onNext: () => void;
  onStop: () => void;
}) {
  const { t } = useTranslation('standups');
  const text = useStandupText();
  const large = 'h-12 px-6 text-base';

  const answers = speaker
    ? state.questions.flatMap((question, index) => {
        const answer = speaker.answers?.[index]?.trim();
        return answer ? [{ question: text.question(question), answer }] : [];
      })
    : [];
  const blockers = speaker ? state.blockers.filter((blocker) => blocker.userId === speaker.userId) : [];
  // The issues they ticked to mention; if none, what the tracker has them working on.
  const issues: StandupIssue[] = !speaker?.userId
    ? []
    : speaker.issues.length > 0
      ? speaker.issues
      : (issuesOf(speaker.userId) ?? []);
  const at = state.people.findIndex((person) => person === speaker);
  const next = speaker ? state.people.slice(at + 1).filter((person) => person.userId !== null) : [];
  const written = state.participants.filter((person) => wrote(person.userId)).length;

  return (
    // As tall as the screen under the meeting bar, so that the queue sits along its bottom.
    <section aria-label={t('live.label')} className="flex min-h-[calc(100svh-9.5rem-1px)] flex-col">
      <div className="flex min-h-14 justify-end">{timer}</div>
      <div className="flex flex-1 flex-col justify-center py-8">
        {!state.live ? (
          <>
            <h2 className="text-5xl leading-tight font-semibold text-balance xl:text-6xl">
              {text.dayLabel(state.day)}
            </h2>
            <ParticipantTiles
              people={state.participants.map((person) => ({ ...person, done: wrote(person.userId) }))}
              presenting
              label={t('participants')}
              doneLabel={t('progress.written')}
              pendingLabel={t('progress.notWritten')}
              className="mt-10"
            />
            <StageProgress
              done={written}
              total={state.participants.length}
              presenting
              className="mt-8 max-w-2xl"
            >
              <Trans
                t={t}
                i18nKey="progress.writtenOf"
                count={written}
                values={{ total: state.participants.length }}
                components={{ count: progressCount }}
              />
            </StageProgress>
            {facilitating && (
              <div className="mt-10">
                <Button size="lg" className={large} onClick={onStart}>
                  <Play />
                  {t('live.start')}
                </Button>
              </div>
            )}
          </>
        ) : speaker ? (
          <>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <span
                aria-hidden
                className="grid size-16 shrink-0 place-items-center rounded-full bg-raised text-xl font-semibold text-fg"
              >
                {initials(speaker.name)}
              </span>
              <h2 className="min-w-0 text-5xl leading-tight font-semibold text-balance wrap-anywhere xl:text-6xl">
                {speaker.name}
              </h2>
              <span className="inline-flex items-center gap-2 rounded-full bg-meeting px-4 py-1.5 text-lg font-medium text-on-fill">
                <Mic aria-hidden className="size-5" />
                {t('person.speaking')}
              </span>
            </div>
            <div
              className={cn(
                'mt-10 grid gap-x-16 gap-y-10',
                issues.length > 0 && 'lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]',
              )}
            >
              {answers.length > 0 || blockers.length > 0 ? (
                <dl className="space-y-8">
                  {answers.map(({ question, answer }) => (
                    <div key={question}>
                      <dt className="text-xl text-fg-muted">{question}</dt>
                      <dd className="mt-1 text-3xl leading-snug whitespace-pre-wrap wrap-anywhere">{answer}</dd>
                    </div>
                  ))}
                  {blockers.length > 0 && (
                    <div>
                      <dt className="text-xl text-fg-muted">{t('blockers.title')}</dt>
                      <dd className="mt-1">
                        <ul className="space-y-2 text-3xl leading-snug">
                          {blockers.map((blocker) => (
                            <li key={blocker.id} className="wrap-anywhere">
                              {blocker.text}
                              {blocker.issue && <span className="text-fg-muted"> · {blocker.issue.key}</span>}
                            </li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  )}
                </dl>
              ) : (
                <p className="text-3xl text-fg-muted">{t('person.noUpdate')}</p>
              )}
              {issues.length > 0 && (
                <div className="space-y-4 lg:border-l lg:border-hairline lg:pl-10">
                  <h3 className="text-xl text-fg-muted">{t('person.inProgress')}</h3>
                  <ul className="space-y-4 text-2xl leading-snug">
                    {issues.map((issue) => (
                      <li key={`${issue.provider}:${issue.id}`} className="wrap-anywhere">
                        <a
                          href={issue.url}
                          target="_blank"
                          rel="noreferrer"
                          className="font-semibold text-brand-text underline-offset-4 hover:underline"
                        >
                          {issue.key}
                        </a>{' '}
                        {issue.title}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            {facilitating && (
              <div className="mt-12 flex flex-wrap gap-3">
                <Button size="lg" className={large} onClick={onNext}>
                  {t('live.next')}
                  <ArrowRight />
                </Button>
                <Button size="lg" variant="outline" className={large} onClick={onStop}>
                  <CircleStop />
                  {t('live.stop')}
                </Button>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="text-5xl leading-tight font-semibold text-balance">{t('live.everyone')}</p>
            {facilitating && (
              <div className="mt-10">
                <Button size="lg" variant="outline" className={large} onClick={onStop}>
                  <CircleStop />
                  {t('live.stop')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      {next.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-hairline pt-5">
          <h3 className="text-base text-fg-muted">{t('live.upNext')}</h3>
          <ol className="flex flex-wrap gap-2">
            {next.map((person) => (
              <li
                key={person.userId}
                className="flex items-center gap-2 rounded-full border border-hairline py-1 pr-3 pl-1 text-base text-fg-secondary"
              >
                <span
                  aria-hidden
                  className="grid size-7 place-items-center rounded-full bg-raised text-xs font-semibold text-fg"
                >
                  {initials(person.name)}
                </span>
                {person.name}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

export function Standup() {
  const { t } = useTranslation('standups');
  const text = useStandupText();
  const { id = '', day } = useParams();
  const { user } = useOrganisation();
  const { state, connected } = useStandup(id, day);
  const navigate = useNavigate();
  // On a shared screen: whoever is speaking, large, without anyone's boxes to write in.
  const presenting = usePresenting();
  const [error, setError] = useState<string>();
  const [showSummary, setShowSummary] = useState(false);
  const [editingQuestions, setEditingQuestions] = useState(false);
  // undefined until it has been asked for.
  const [tracker, setTracker] = useState<StandupIssuesState>();
  useKeepFocus(state);

  // Each person's issues in progress are for the day being lived, not one that is over.
  const askForIssues = state !== undefined && state !== null && state.day === state.today && !state.archived;
  useEffect(() => {
    if (!askForIssues) return;
    let stopped = false;
    const load = () =>
      api<StandupIssuesState>('GET', `/api/standups/${id}/issues`).then(
        (found) => !stopped && setTracker(found),
        () => undefined,
      );
    load();
    const interval = setInterval(load, ISSUES_REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(interval);
    };
  }, [id, askForIssues]);

  const speaker = state?.people.find((person) => person.userId && person.userId === state.speakerId);
  const announcement = useStoryAnnouncement(
    state !== undefined && state !== null,
    state?.live ? state.speakerId : null,
    speaker?.name,
    t('live.announce'),
  );
  useYourTurnNotification({
    isMyTurn: Boolean(state?.live && speaker?.userId === user.id),
    meetingName: state?.name,
    path: `/standups/${id}`,
  });

  const issuesByPerson = useMemo(
    () => new Map(tracker?.people.map((person) => [person.userId, person.issues])),
    [tracker],
  );
  const showTracker = useMemo(
    () => new Set(tracker?.people.flatMap((person) => person.issues.map((issue) => issue.provider))).size > 1,
    [tracker],
  );

  if (state === undefined) return <MeetingLoading />;

  if (state === null) {
    return (
      <div className="mx-auto max-w-md space-y-4 py-16 text-center">
        <PageTitle title={t('notAvailable.title')} />
        <h1 className="text-2xl font-semibold tracking-tight">{t('notAvailable.title')}</h1>
        <p className="text-muted-foreground">{t('notAvailable.description')}</p>
        <Button asChild variant="outline">
          <Link to="/standups">{t('notAvailable.back')}</Link>
        </Button>
      </div>
    );
  }

  const base = `/api/standups/${id}`;
  const isToday = state.day === state.today;
  // An archived stand-up, or a day that is over, can be looked at but not changed.
  const readOnly = state.archived || !isToday;
  const facilitating = !readOnly && state.canFacilitate;

  /** Sends a change to the server. The new state arrives over the WebSocket. */
  const send = async (method: 'POST' | 'DELETE', path: string, body?: object) => {
    const problem = await errorMessage(api(method, `${base}/${path}`, body));
    setError(problem);
    return problem;
  };
  /** Sends a change to the day on the page, so that a page left open past midnight is refused, not written into the new day. */
  const sendDay = (path: string, body: object = {}) => send('POST', path, { day: state.day, ...body });

  const days = [...new Set([state.today, ...state.days])];
  const everyone = state.people.filter((person) => person.userId !== null);

  const dayLabel = (
    <>
      {text.dayLabel(state.day)}
      {isToday && <span className="font-normal text-muted-foreground"> · {t('day.today')}</span>}
    </>
  );

  /** Whether someone has written their update on the day shown. */
  const wrote = (userId: string) =>
    state.people.some((person) => person.userId === userId && person.answers?.some((answer) => answer.trim()));
  const writtenHere = state.participants.filter((person) => wrote(person.userId)).length;

  const notices = (!connected || error || state.archived || !isToday || (tracker?.problems.length ?? 0) > 0) && (
    <div className="space-y-2">
      {state.archived && (
        <Alert role="status">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {t('archivedNotice')}
            <Button size="sm" variant="outline" onClick={() => send('POST', 'restore')}>
              {t('restore')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {!state.archived && !isToday && (
        <Alert role="status">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {t('dayOver')}
            <Button asChild size="sm" variant="outline">
              <Link to={`/standups/${id}`} onClick={() => setShowSummary(false)}>
                {t('goToToday')}
              </Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {!readOnly &&
        tracker?.problems.map((problem) => (
          <Alert key={problem} role="status">
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        ))}
      {!connected && (
        <Alert role="status">
          <AlertDescription>{t('reconnecting')}</AlertDescription>
        </Alert>
      )}
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );

  return (
    // Presenting takes the whole width of the screen.
    <div
      data-meeting="standup"
      data-layout={presenting ? 'wide' : undefined}
      className={cn(presenting && 'mx-auto max-w-7xl')}
    >
      <MeetingHeader
        type="standup"
        meeting={state}
        basePath={base}
        noun={t('noun')}
        deleteDescription={t('deleteDescription')}
        list={{ path: '/standups', label: t('allStandups') }}
        // Presenting, the timer is drawn large in the meeting instead.
        status={!readOnly && !presenting && <Timer kind="standup" id={id} canControl={state.canFacilitate} />}
        host={readOnly ? undefined : { meeting: state, userId: user.id }}
        summary={{
          shown: showSummary,
          onToggle: () => setShowSummary(!showSummary),
          label: showSummary ? t('summary.back') : t('summary.button'),
          icon: ClipboardList,
        }}
        share={{ path: `/standups/${id}` }}
        menuItems={
          state.canEditQuestions && !readOnly ? (
            <DropdownMenuItem onSelect={() => setEditingQuestions(true)}>
              <HelpCircle />
              {t('menu.questions')}
            </DropdownMenuItem>
          ) : undefined
        }
      />

      <p role="status" className="sr-only">
        {announcement}
      </p>

      {presenting && !showSummary ? (
        <>
          {notices && <div className="mb-6">{notices}</div>}
          <SpeakerStage
            state={state}
            speaker={state.live ? speaker : undefined}
            facilitating={facilitating}
            issuesOf={(userId) =>
              askForIssues && tracker?.connected ? (issuesByPerson.get(userId) ?? []) : undefined
            }
            wrote={wrote}
            timer={!readOnly && <Timer kind="standup" id={id} canControl={state.canFacilitate} size="large" />}
            onStart={() => sendDay('live/start')}
            onNext={() => sendDay('live/next')}
            onStop={() => sendDay('live/stop')}
          />
        </>
      ) : (
      // One column, centred at the width the health check uses too.
      <div className="mx-auto max-w-3xl">
      <div className="mb-8 space-y-4">

        {/* The day shows once: as the picker when there are other days to go
            to, and as plain text when there are not. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          {days.length > 1 ? (
            <NativeSelect
              aria-label={t('day.select')}
              className="[&>select]:font-semibold pointer-coarse:[&>select]:h-10"
              value={state.day}
              onChange={(event) => {
                setShowSummary(false);
                navigate(
                  event.target.value === state.today
                    ? `/standups/${id}`
                    : `/standups/${id}/${event.target.value}`,
                );
              }}
            >
              {days.map((entry) => (
                <NativeSelectOption key={entry} value={entry}>
                  {entry === state.today
                    ? t('day.option', { day: text.dayLabel(entry) })
                    : text.dayLabel(entry)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : (
            <p className="font-semibold">{dayLabel}</p>
          )}
        </div>

        {/* Who is here, and who has written their update, as planning shows who has voted. */}
        <ParticipantTiles
          people={state.participants.map((person) => ({ ...person, done: wrote(person.userId) }))}
          you={user.id}
          presenting={false}
          label={t('participants')}
          doneLabel={t('progress.written')}
          pendingLabel={t('progress.notWritten')}
          className="pt-1"
        />
        {!readOnly && (
          <StageProgress done={writtenHere} total={state.participants.length} presenting={false} className="max-w-xl">
            <Trans
              t={t}
              i18nKey="progress.writtenOf"
              count={writtenHere}
              values={{ total: state.participants.length }}
              components={{ count: progressCount }}
            />
          </StageProgress>
        )}

        {notices}
      </div>

      {showSummary ? (
        <>
          <BackToMeeting label={t('summary.back')} onClick={() => setShowSummary(false)} />
          <StandupSummary
            id={id}
            day={state.day}
            version={JSON.stringify([state.people, state.blockers, state.actions, state.questions])}
          />
        </>
      ) : (
        <div className="space-y-10">
          {editingQuestions && state.canEditQuestions && !readOnly && (
            <StandupQuestions
              questions={state.questions}
              onSave={(questions) => send('POST', 'questions', { questions })}
              onClose={() => setEditingQuestions(false)}
            />
          )}

          {!readOnly && (
            <section aria-label={t('live.label')} className="space-y-4 empty:hidden">
              {state.live ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-meeting bg-meeting-soft p-3 sm:px-4">
                  <p className="min-w-0 flex-1 font-medium wrap-anywhere">
                    {speaker ? t('live.nowSpeaking', { name: speaker.name }) : t('live.everyone')}
                  </p>
                  {facilitating && (
                    <div className="flex flex-wrap items-center gap-2">
                      {speaker && (
                        <Button onClick={() => sendDay('live/next')}>
                          {t('live.next')}
                          <ArrowRight />
                        </Button>
                      )}
                      <NativeSelect
                        size="sm"
                        aria-label={t('live.giveTurn')}
                        className="pointer-coarse:[&>select]:h-10"
                        value=""
                        onChange={(event) =>
                          event.target.value && sendDay('live/speaker', { userId: event.target.value })
                        }
                      >
                        <NativeSelectOption value="">{t('live.giveTurnOption')}</NativeSelectOption>
                        {everyone.map((person) => (
                          <NativeSelectOption key={person.userId} value={person.userId!}>
                            {person.name}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                      <Button variant="outline" onClick={() => sendDay('live/stop')}>
                        <CircleStop />
                        {t('live.stop')}
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                facilitating && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <Button onClick={() => sendDay('live/start')}>
                      <Play />
                      {t('live.start')}
                    </Button>
                    <p className="text-sm text-muted-foreground">{t('live.startHint')}</p>
                  </div>
                )
              )}

              {facilitating && (
                <div className="flex flex-wrap items-center gap-3">
                  <NativeSelect
                    size="sm"
                    aria-label={t('order.select')}
                    className="pointer-coarse:[&>select]:h-10"
                    value={state.order}
                    onChange={(event) => send('POST', 'order', { order: event.target.value as StandupOrder })}
                  >
                    {STANDUP_ORDERS.map((order) => (
                      <NativeSelectOption key={order} value={order}>
                        {t('order.label', { name: text.orderName(order) })}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  {state.order === 'shuffled' && (
                    <Button size="sm" variant="outline" onClick={() => sendDay('shuffle')}>
                      <Shuffle />
                      {t('order.shuffleAgain')}
                    </Button>
                  )}
                </div>
              )}
            </section>
          )}

          <section aria-labelledby="people-heading" className="space-y-3">
            <h2 id="people-heading" className="text-xl font-semibold">
              {t('updates.title')}
            </h2>
            {state.people.length === 0 ? (
              <p className="rounded-lg border border-dashed px-4 py-10 text-center text-muted-foreground">
                {isToday ? t('updates.nobodyToday') : t('updates.nobodyPast')}
              </p>
            ) : (
              <ul className="space-y-3">
                {state.people.map((person, index) => {
                  const mine = person.userId === user.id;
                  return (
                    <StandupPersonCard
                      key={person.userId ?? `former-${index}`}
                      person={person}
                      questions={state.questions}
                      speaking={state.live && person.userId !== null && person.userId === state.speakerId}
                      editable={mine && !readOnly}
                      // No issues column without a tracker connection, or on a day that is over.
                      issues={
                        askForIssues && tracker?.connected && person.userId
                          ? (issuesByPerson.get(person.userId) ?? [])
                          : undefined
                      }
                      showTracker={showTracker}
                      onSaveAnswers={(answers) => sendDay('answers', { answers })}
                      onTick={(issue: StandupIssue, picked) =>
                        sendDay('issues', { provider: issue.provider, issueId: issue.id, picked })
                      }
                    />
                  );
                })}
              </ul>
            )}
          </section>

          <StandupBlockers state={state} userId={user.id} canChange={!readOnly} send={send} />
        </div>
      )}
      </div>
      )}
    </div>
  );
}
