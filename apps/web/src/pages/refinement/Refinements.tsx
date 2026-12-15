import type { RefinementSummary } from '@openscrum/shared';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { MeetingList, MeetingRow } from '../../components/MeetingRow.tsx';
import { api, errorMessage } from '../../api.ts';
import { InlineForm, PageHeader } from '../../ui.tsx';
import { ArchivedMeetings } from '../meeting/ArchivedMeetings.tsx';
import { AsyncBadge, useAsyncStart } from '../retrospectives/AsyncMeeting.tsx';
import { MeetingMenu, TeamFilter, TeamPicker, useTeamLabel } from '../teams/TeamControls.tsx';
import {
  startTeam,
  useStartTeam,
  useTeamFilter,
  useTeams,
  type InTeam,
} from '../teams/useTeams.ts';

/**
 * The organisation's refinement meetings, newest first, or with `?archived`,
 * the archived meetings instead.
 */
export function Refinements() {
  const { t } = useTranslation('refinement');
  const navigate = useNavigate();
  const archived = useSearchParams()[0].has('archived');
  // Set when coming here because a meeting was deleted.
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  // undefined while loading.
  const [meetings, setMeetings] = useState<(RefinementSummary & InTeam)[]>();
  const { teams, defaultTeamId } = useTeams();
  const [startIn, setStartIn] = useStartTeam(defaultTeamId);
  const teamFilter = useTeamFilter(teams);
  const teamLabel = useTeamLabel(teams);
  const asyncStart = useAsyncStart(t('async.start'));

  const load = useCallback(() => {
    api<(RefinementSummary & InTeam)[]>('GET', `/api/refinements?${teamFilter.query}`).then(
      setMeetings,
      () => setMeetings([]),
    );
  }, [teamFilter.query]);

  useEffect(() => {
    if (!archived) load();
  }, [archived, load]);

  const moveTo = async (id: string, teamId: string | null) => {
    await errorMessage(api('POST', `/api/refinements/${id}/team`, { teamId }));
    load();
  };

  if (archived) {
    return (
      <ArchivedMeetings
        listPath="/api/refinements"
        openPath={(id) => `/refinement/${id}`}
        backTo="/refinement"
        backLabel={t('list.all')}
        title={t('list.archivedTitle')}
        empty={t('list.archivedEmpty')}
      />
    );
  }

  return (
    <>
      <PageHeader
        title={t('list.title')}
        description={t('list.description')}
      >
        <InlineForm
          className="w-full sm:w-80"
          label={t('list.startLabel')}
          placeholder={t('list.startPlaceholder')}
          submitLabel={t('list.start')}
          disabled={!asyncStart.valid}
          action={async (name) => {
            try {
              const meeting = await api<{ id: string }>('POST', '/api/refinements', {
                name,
                ...startTeam(startIn),
                ...asyncStart.body,
              });
              navigate(`/refinement/${meeting.id}`);
            } catch (failure) {
              return (failure as Error).message;
            }
          }}
        >
          <TeamPicker id="refinement-team" teams={teams} value={startIn} onChange={setStartIn} />
          {asyncStart.fields}
        </InlineForm>
      </PageHeader>

      <section aria-labelledby="refinements-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 id="refinements-heading" className="font-semibold">
            {t('list.heading')}
          </h2>
          <div className="flex items-center gap-4">
            <TeamFilter teams={teams} value={teamFilter.filter} onChange={teamFilter.change} />
            <Link
              to="/refinement?archived"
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
                to={`/refinement/${meeting.id}`}
                name={meeting.name}
                badges={<AsyncBadge endsAt={meeting.asyncEndsAt} revealedAt={meeting.asyncRevealedAt} />}
                date={{ at: meeting.createdAt }}
                team={teamLabel(meeting.teamId)}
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
