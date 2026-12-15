import { cardsProblem, type PlanningSessionSummary } from '@openscrum/shared';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { MeetingList, MeetingRow } from '../../components/MeetingRow.tsx';
import { api, errorMessage } from '../../api.ts';
import { ErrorMessage, InlineForm, PageHeader } from '../../ui.tsx';
import { CardsPicker } from '../CardsPicker.tsx';
import { ArchivedMeetings } from '../meeting/ArchivedMeetings.tsx';
import { AsyncBadge, useAsyncStart } from '../retrospectives/AsyncMeeting.tsx';
import { MeetingMenu, TeamFilter, TeamPicker, useTeamLabel } from '../teams/TeamControls.tsx';
import { startTeam, useStartTeam, useTeamFilter, useTeams } from '../teams/useTeams.ts';

/**
 * The organisation's planning poker sessions, newest first, or with
 * `?archived`, the archived sessions instead.
 */
export function PlanningSessions() {
  const { t } = useTranslation('planning');
  const navigate = useNavigate();
  const archived = useSearchParams()[0].has('archived');
  // Set when coming here because a session was deleted.
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  // undefined while loading.
  const [sessions, setSessions] = useState<PlanningSessionSummary[]>();
  const [error, setError] = useState<string>();
  // Set when the list could not be loaded, so it is not mistaken for an empty one.
  const [loadFailed, setLoadFailed] = useState(false);
  // The cards the organisation's sessions start with, and (once someone
  // chooses others) the cards for the next session.
  const [defaultCards, setDefaultCards] = useState<string[]>();
  const [cards, setCards] = useState<string[]>();
  const { teams, defaultTeamId } = useTeams();
  const [startIn, setStartIn] = useStartTeam(defaultTeamId);
  const teamFilter = useTeamFilter(teams);
  const teamLabel = useTeamLabel(teams);
  const asyncStart = useAsyncStart();

  // The team's cards where it has its own, otherwise the organisation's.
  useEffect(() => {
    if (archived) return;
    api<{ cards: string[] }>('GET', `/api/planning/default-cards?team=${startIn}`).then(
      (result) => setDefaultCards(result.cards),
      () => setDefaultCards(undefined),
    );
  }, [archived, startIn]);

  const load = useCallback(() => {
    api<PlanningSessionSummary[]>('GET', `/api/planning/sessions?${teamFilter.query}`).then(
      (result) => {
        setLoadFailed(false);
        setSessions(result);
      },
      () => setLoadFailed(true),
    );
  }, [teamFilter.query]);

  useEffect(() => {
    if (archived) return;
    setSessions(undefined);
    setLoadFailed(false);
    load();
  }, [archived, load]);

  const moveTo = async (id: string, teamId: string | null) => {
    setError(await errorMessage(api('POST', `/api/planning/sessions/${id}/team`, { teamId })));
    load();
  };

  if (archived) {
    return (
      <ArchivedMeetings
        listPath="/api/planning/sessions"
        openPath={(id) => `/planning/${id}`}
        backTo="/planning"
        backLabel={t('home.all')}
        title={t('home.archivedTitle')}
        empty={t('home.emptyArchived')}
      />
    );
  }

  return (
    <>
      <PageHeader title={t('home.title')} description={t('home.description')}>
        {/* Starting a session is one field beside the title, so the list of
            sessions below stays the first thing read. */}
        <InlineForm
          className="w-full sm:w-80"
          collapseOptions
          label={t('home.startLabel')}
          placeholder={t('home.startPlaceholder')}
          submitLabel={t('home.start')}
          disabled={Boolean(cards && cardsProblem(cards)) || !asyncStart.valid}
          action={async (name) => {
            try {
              // Left out unless chosen here, so the server uses the
              // organisation's cards even if they had not loaded yet.
              const session = await api<{ id: string }>('POST', '/api/planning/sessions', {
                name,
                cards,
                ...startTeam(startIn),
                ...asyncStart.body,
              });
              navigate(`/planning/${session.id}`);
            } catch (failure) {
              return (failure as Error).message;
            }
          }}
        >
          <TeamPicker
            id="session-team"
            teams={teams}
            value={startIn}
            onChange={(teamId) => {
              // Another team may have other cards; those chosen for the last one are dropped.
              setCards(undefined);
              setStartIn(teamId);
            }}
          />
          {asyncStart.fields}
          {defaultCards && (
            <div className="pt-1">
              <CardsPicker
                key={`${startIn}:${defaultCards.join()}`}
                cards={cards ?? defaultCards}
                onChange={setCards}
              />
            </div>
          )}
        </InlineForm>
      </PageHeader>

      <section aria-labelledby="sessions-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 id="sessions-heading" className="font-semibold">
            {t('home.sessions')}
          </h2>
          <div className="flex items-center gap-4">
            <TeamFilter teams={teams} value={teamFilter.filter} onChange={teamFilter.change} />
            <Link
              to="/confidence-votes"
              className="text-sm text-muted-foreground underline-offset-2 hover:underline"
            >
              {t('session.confidenceVotesLink')}
            </Link>
            <Link
              to="/planning?archived"
              className="text-sm text-muted-foreground underline-offset-2 hover:underline"
            >
              {t('home.archivedLink')}
            </Link>
          </div>
        </div>
        {notice && (
          <Alert role="status">
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        )}
        <ErrorMessage>{error}</ErrorMessage>
        {loadFailed && (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              {t('home.loadFailed')}
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setLoadFailed(false);
                  load();
                }}
              >
                {t('home.tryAgain')}
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {!loadFailed && sessions?.length === 0 && (
          <p className="rounded-lg border border-dashed px-4 py-10 text-center text-muted-foreground">
            {teamFilter.filter !== 'all' ? t('home.emptyTeam') : t('home.empty')}
          </p>
        )}
        {sessions && sessions.length > 0 && (
          <MeetingList>
            {sessions.map((session) => (
              <MeetingRow
                key={session.id}
                to={`/planning/${session.id}`}
                name={session.name}
                badges={
                  <AsyncBadge endsAt={session.asyncEndsAt} revealedAt={session.asyncRevealedAt} />
                }
                date={{ at: session.createdAt }}
                team={teamLabel(session.teamId)}
                action={
                  <MeetingMenu
                    teams={teams}
                    teamId={session.teamId}
                    meetingName={session.name}
                    onMove={(teamId) => moveTo(session.id, teamId)}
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
