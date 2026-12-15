import type { ConfidenceVoteListItem } from '@openscrum/shared';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, errorMessage } from '../../api.ts';
import { MeetingList, MeetingRow } from '../../components/MeetingRow.tsx';
import { useFormat } from '../../i18n/index.ts';
import { ErrorMessage, InlineForm, PageHeader } from '../../ui.tsx';
import { ArchivedMeetings } from '../meeting/ArchivedMeetings.tsx';
import { MeetingMenu, TeamFilter, TeamPicker, useTeamLabel } from '../teams/TeamControls.tsx';
import { startTeam, useStartTeam, useTeamFilter, useTeams } from '../teams/useTeams.ts';

/**
 * Standalone sprint confidence votes (Fist of Five): quick 60-second checks
 * that teams can also run outside a planning poker session or capacity plan.
 */
export function ConfidenceVotes() {
  const { t } = useTranslation('confidence');
  const format = useFormat();
  const navigate = useNavigate();
  const idPrefix = useId();
  const archived = useSearchParams()[0].has('archived');
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  const [items, setItems] = useState<ConfidenceVoteListItem[]>();
  const [error, setError] = useState<string>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [facilitated, setFacilitated] = useState(false);
  const { teams, defaultTeamId } = useTeams();
  const [startIn, setStartIn] = useStartTeam(defaultTeamId);
  const teamFilter = useTeamFilter(teams);
  const teamLabel = useTeamLabel(teams);

  const load = useCallback(() => {
    api<ConfidenceVoteListItem[]>('GET', `/api/confidence-votes?${teamFilter.query}`).then(
      (result) => {
        setLoadFailed(false);
        setItems(result);
      },
      () => setLoadFailed(true),
    );
  }, [teamFilter.query]);

  useEffect(() => {
    if (archived) return;
    setItems(undefined);
    setLoadFailed(false);
    load();
  }, [archived, load]);

  const moveTo = async (id: string, teamId: string | null) => {
    setError(await errorMessage(api('POST', `/api/confidence-votes/${id}/team`, { teamId })));
    load();
  };

  if (archived) {
    return (
      <ArchivedMeetings
        listPath="/api/confidence-votes"
        openPath={(id) => `/confidence-votes/${id}`}
        backTo="/confidence-votes"
        backLabel={t('list.all')}
        title={t('list.archivedTitle')}
        empty={t('list.emptyArchived')}
      />
    );
  }

  return (
    <>
      <PageHeader title={t('list.title')} description={t('list.description')}>
        <InlineForm
          className="w-full sm:w-80"
          collapseOptions
          label={t('list.startLabel')}
          placeholder={t('list.startPlaceholder')}
          submitLabel={t('list.start')}
          action={async (name) => {
            try {
              const created = await api<{ id: string }>('POST', '/api/confidence-votes', {
                name,
                prompt: prompt.trim() || undefined,
                facilitated,
                ...startTeam(startIn),
              });
              navigate(`/confidence-votes/${created.id}`);
            } catch (failure) {
              return (failure as Error).message;
            }
          }}
        >
          <TeamPicker id={`${idPrefix}-team`} teams={teams} value={startIn} onChange={setStartIn} />
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-prompt`}>{t('list.customPrompt')}</Label>
            <Input
              id={`${idPrefix}-prompt`}
              maxLength={300}
              value={prompt}
              placeholder={t('list.customPromptPlaceholder')}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={facilitated}
              onCheckedChange={(checked) => setFacilitated(checked === true)}
            />
            <span>{t('list.hostMode')}</span>
          </label>
        </InlineForm>
      </PageHeader>

      {notice && (
        <Alert role="status" className="mb-6">
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
      <ErrorMessage>{error}</ErrorMessage>

      <section aria-labelledby={`${idPrefix}-heading`} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 id={`${idPrefix}-heading`} className="font-semibold">
            {t('list.heading')}
          </h2>
          <div className="flex items-center gap-4">
            <TeamFilter teams={teams} value={teamFilter.filter} onChange={teamFilter.change} />
            <Link
              to="/confidence-votes?archived"
              className="text-sm text-muted-foreground underline-offset-2 hover:underline"
            >
              {t('list.archivedLink')}
            </Link>
          </div>
        </div>

        {loadFailed ? (
          <ErrorMessage>{t('list.loadFailed')}</ErrorMessage>
        ) : items === undefined ? null : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('list.empty')}</p>
        ) : (
          <MeetingList>
            {items.map((item) => (
              <MeetingRow
                key={item.id}
                to={`/confidence-votes/${item.id}`}
                name={item.name}
                meta={[
                  teamLabel(item.teamId),
                  format.date(item.createdAt),
                  t('list.votes', { count: item.voteCount }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
                badges={
                  <>
                    {item.revealed && item.average !== null ? (
                      <Badge variant="secondary" className="figures">
                        {t('list.average', {
                          average: format.number(item.average, { maximumFractionDigits: 1 }),
                        })}
                      </Badge>
                    ) : (
                      <Badge variant="outline">{t('list.notRevealed')}</Badge>
                    )}
                    {item.revealed && item.concernCount > 0 && (
                      <Badge variant="destructive" className="figures">
                        {t('list.concerns', { count: item.concernCount })}
                      </Badge>
                    )}
                  </>
                }
                action={
                  <MeetingMenu
                    meetingName={item.name}
                    teamId={item.teamId}
                    teams={teams}
                    onMove={(teamId) => moveTo(item.id, teamId)}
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
