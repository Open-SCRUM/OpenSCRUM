import type { HealthCheckSummary as HealthCheckListItem } from '@openscrum/shared';
import { Lock } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { MeetingList, MeetingRow } from '../../components/MeetingRow.tsx';
import { ScheduledList } from '../../components/ScheduleNext.tsx';
import { api, errorMessage } from '../../api.ts';
import { useOrganisation } from '../../organisation.ts';
import { InlineForm, PageHeader } from '../../ui.tsx';
import { ArchivedMeetings } from '../meeting/ArchivedMeetings.tsx';
import { AsyncBadge, useAsyncStart } from '../retrospectives/AsyncMeeting.tsx';
import { actionListPath } from '../actions/TeamActions.tsx';
import { MeetingMenu, TeamFilter, TeamPicker, useTeamLabel } from '../teams/TeamControls.tsx';
import {
  startTeam,
  useStartTeam,
  useTeamFilter,
  useTeams,
  type InTeam,
} from '../teams/useTeams.ts';

/**
 * The organisation's health checks, newest first, or with `?archived`,
 * the archived health checks instead.
 */
export function HealthChecks() {
  const { t } = useTranslation('health-checks');
  const navigate = useNavigate();
  const archived = useSearchParams()[0].has('archived');
  // Set when coming here because a meeting was deleted.
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  const { user } = useOrganisation();
  // undefined while loading.
  const [meetings, setMeetings] = useState<(HealthCheckListItem & InTeam)[]>();
  const [isPrivate, setIsPrivate] = useState(false);
  const { teams, defaultTeamId } = useTeams();
  const [startIn, setStartIn] = useStartTeam(defaultTeamId);
  const canStartPrivate = Boolean(
    startIn && teams.find((team) => team.id === startIn)?.members.some((member) => member.userId === user.id),
  );
  const teamFilter = useTeamFilter(teams);
  const teamLabel = useTeamLabel(teams);
  const asyncStart = useAsyncStart();

  const load = useCallback(() => {
    api<(HealthCheckListItem & InTeam)[]>('GET', `/api/health-checks?${teamFilter.query}`).then(
      setMeetings,
      () => setMeetings([]),
    );
  }, [teamFilter.query]);

  useEffect(() => {
    if (!archived) load();
  }, [archived, load]);

  useEffect(() => {
    if (archived) return;
    api<{ isPrivate?: boolean }>('GET', `/api/health-checks/start-defaults?team=${startIn}`).then(
      (result) => setIsPrivate(Boolean(result.isPrivate)),
      () => {},
    );
  }, [archived, startIn]);

  const moveTo = async (id: string, teamId: string | null) => {
    await errorMessage(api('POST', `/api/health-checks/${id}/team`, { teamId }));
    load();
  };

  if (archived) {
    return (
      <ArchivedMeetings
        listPath="/api/health-checks"
        openPath={(id) => `/health-checks/${id}`}
        backTo="/health-checks"
        backLabel={t('allHealthChecks')}
        title={t('list.archivedTitle')}
        empty={t('list.archivedEmpty')}
      />
    );
  }

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('description')}
      >
        <InlineForm
          className="w-full sm:w-80"
          label={t('start.label')}
          placeholder={t('start.placeholder')}
          submitLabel={t('start.submit')}
          disabled={!asyncStart.valid}
          action={async (name) => {
            try {
              const meeting = await api<{ id: string }>('POST', '/api/health-checks', {
                name,
                isPrivate: canStartPrivate ? isPrivate : false,
                ...startTeam(startIn),
                ...asyncStart.body,
              });
              navigate(`/health-checks/${meeting.id}`);
            } catch (failure) {
              return (failure as Error).message;
            }
          }}
        >
          <TeamPicker id="health-check-team" teams={teams} value={startIn} onChange={setStartIn} />
          {asyncStart.fields}
          {canStartPrivate && (
            <div className="flex items-center gap-2 pt-1">
              <Checkbox
                id="health-check-private"
                checked={isPrivate}
                onCheckedChange={(checked) => setIsPrivate(checked === true)}
              />
              <Label htmlFor="health-check-private" className="text-sm font-normal text-muted-foreground">
                {t('start.private')}
              </Label>
            </div>
          )}
        </InlineForm>
      </PageHeader>

      <ScheduledList kind="health-check" query={teamFilter.query} />

      <section aria-labelledby="health-checks-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 id="health-checks-heading" className="font-semibold">
            {t('title')}
          </h2>
          <div className="flex items-center gap-4">
            <TeamFilter teams={teams} value={teamFilter.filter} onChange={teamFilter.change} />
            {/* The action list of the team shown, or the first a person picks there. */}
            <Link
              to={actionListPath(teams.some((team) => team.id === teamFilter.filter) ? teamFilter.filter : null)}
              className="text-sm text-muted-foreground underline-offset-2 hover:underline"
            >
              {t('title', { ns: 'actions' })}
            </Link>
            <Link
              to="/health-checks/history"
              className="text-sm text-muted-foreground underline-offset-2 hover:underline"
            >
              {t('list.history')}
            </Link>
            <Link
              to="/health-checks?archived"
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
            {teamFilter.filter !== 'all'
              ? t('list.emptyTeam')
              : t('list.empty')}
          </p>
        )}
        {meetings && meetings.length > 0 && (
          <MeetingList>
            {meetings.map((meeting) => (
              <MeetingRow
                key={meeting.id}
                to={`/health-checks/${meeting.id}`}
                name={meeting.name}
                badges={
                  meeting.isPrivate || (meeting.asyncEndsAt && !meeting.asyncRevealedAt) ? (
                    <>
                      {meeting.isPrivate && (
                        <Badge variant="secondary" className="gap-1">
                          <Lock aria-hidden className="size-3" />
                          {t('privacy.badge', { ns: 'meeting' })}
                        </Badge>
                      )}
                      <AsyncBadge endsAt={meeting.asyncEndsAt} revealedAt={meeting.asyncRevealedAt} />
                    </>
                  ) : undefined
                }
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
