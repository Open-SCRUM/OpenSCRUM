import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { MeetingList, MeetingRow } from '../../components/MeetingRow.tsx';
import { api, errorMessage } from '../../api.ts';
import { ErrorMessage, PageTitle } from '../../ui.tsx';
import { useTeamLabel } from '../teams/TeamControls.tsx';
import { useTeamFilter, useTeams } from '../teams/useTeams.ts';

type ArchivedMeeting = {
  id: string;
  name: string;
  archivedAt: string | null;
  createdAt: string;
  teamId?: string | null;
};

/**
 * The archived meetings of one kind, each with a button to restore it, limited
 * to the team chosen on the main list. A meeting can still be opened from here,
 * but not changed until it is restored. It needs `listPath` to answer
 * `?archived=true` with the archived meetings, to take the `team` parameter,
 * and each meeting's `restore` route to exist under it.
 */
export function ArchivedMeetings({
  listPath,
  openPath,
  backTo,
  backLabel,
  title,
  empty,
}: {
  /** The API path of the list, such as `/api/refinements`. */
  listPath: string;
  /** The page a meeting opens at. */
  openPath: (id: string) => string;
  /** The page of the main list, and what to call the way back to it. */
  backTo: string;
  backLabel: string;
  title: string;
  empty: string;
}) {
  const { t } = useTranslation('meeting');
  const { teams, loaded } = useTeams();
  const teamLabel = useTeamLabel(teams);
  const { filter, query } = useTeamFilter(teams);
  const { t: teamText } = useTranslation('team');
  // What the list is narrowed to, shown beside the title; nothing for all teams.
  const narrowedTo =
    filter === 'mine' ? teamText('filter.mine') : teams.find((team) => team.id === filter)?.name;
  // undefined while loading.
  const [meetings, setMeetings] = useState<ArchivedMeeting[]>();
  const [error, setError] = useState<string>();

  const load = useCallback(
    () =>
      api<ArchivedMeeting[]>('GET', `${listPath}?archived=true&${query}`).then(setMeetings, () =>
        setMeetings([]),
      ),
    [listPath, query],
  );

  // A remembered team is only known once the teams are, so asking sooner would
  // ask for every team's meetings, and that answer could arrive last.
  useEffect(() => {
    if (loaded) load();
  }, [loaded, load]);

  const restore = async (id: string) => {
    setError(await errorMessage(api('POST', `${listPath}/${id}/restore`)));
    load();
  };

  return (
    <>
      <div className="mb-10 space-y-1">
        <Button asChild variant="ghost" size="sm" className="-ml-2 text-muted-foreground">
          <Link to={backTo}>
            <ArrowLeft />
            {backLabel}
          </Link>
        </Button>
        <PageTitle title={narrowedTo ? `${title} · ${narrowedTo}` : title} />
        <h1 className="text-2xl font-semibold tracking-tight text-balance">
          {title}
          {narrowedTo && <span className="text-muted-foreground"> · {narrowedTo}</span>}
        </h1>
        <p className="max-w-prose text-muted-foreground">
          {t('archived.intro')}
        </p>
      </div>

      <section aria-label={title} className="space-y-3">
        <ErrorMessage>{error}</ErrorMessage>
        {meetings?.length === 0 && (
          <p className="rounded-lg border border-dashed px-4 py-10 text-center text-muted-foreground">
            {empty}
          </p>
        )}
        {meetings && meetings.length > 0 && (
          <MeetingList>
            {meetings.map((meeting) => (
              <MeetingRow
                key={meeting.id}
                to={openPath(meeting.id)}
                name={meeting.name}
                date={{ at: meeting.archivedAt ?? meeting.createdAt, archived: meeting.archivedAt !== null }}
                team={teamLabel(meeting.teamId ?? null)}
                action={
                  <Button
                    variant="outline"
                    size="xs"
                    aria-label={t('archived.restoreNamed', { name: meeting.name })}
                    onClick={() => restore(meeting.id)}
                  >
                    {t('archived.restore')}
                  </Button>
                }
              />
            ))}
          </MeetingList>
        )}
      </section>
    </>
  );
}
