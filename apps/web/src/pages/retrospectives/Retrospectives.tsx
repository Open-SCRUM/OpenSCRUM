import {
  DEFAULT_RETRO_TEMPLATE,
  DEFAULT_RETRO_VOTES,
  MAX_RETRO_COLUMN_NAME,
  MAX_RETRO_COLUMN_PROMPT,
  MAX_RETRO_COLUMNS,
  MAX_RETRO_VOTES,
  MIN_RETRO_COLUMNS,
  type AsyncListed,
  type RetrospectiveSummary,
} from '@openscrum/shared';
import { Lock, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MeetingList, MeetingRow } from '../../components/MeetingRow.tsx';
import { ScheduledList } from '../../components/ScheduleNext.tsx';
import { TemplatePicker } from './TemplatePicker.tsx';
import { api, errorMessage } from '../../api.ts';
import { useOrganisation } from '../../organisation.ts';
import { Button, InlineForm, PageHeader } from '../../ui.tsx';
import { ArchivedMeetings } from '../meeting/ArchivedMeetings.tsx';
import { AsyncBadge, useAsyncStart } from './AsyncMeeting.tsx';
import { useRetroText } from './useRetroText.ts';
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
 * The organisation's retrospectives, newest first, or with `?archived`, the
 * archived ones instead.
 */
export function Retrospectives() {
  const { t } = useTranslation('retrospectives');
  const text = useRetroText();
  const navigate = useNavigate();
  const archived = useSearchParams()[0].has('archived');
  // Set when coming here because a retrospective was deleted.
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  // undefined while loading.
  const [retrospectives, setRetrospectives] = useState<(RetrospectiveSummary & InTeam & AsyncListed)[]>();
  const [votes, setVotes] = useState(DEFAULT_RETRO_VOTES);
  // A built-in template's id, or custom. Starts as the organisation's choice.
  const [template, setTemplate] = useState<string>(DEFAULT_RETRO_TEMPLATE);
  const [custom, setCustom] = useState([{ name: '', prompt: '' }, { name: '', prompt: '' }]);
  const isCustom = template === 'custom';
  const { user } = useOrganisation();
  // An icebreaker is chosen for each retrospective; it is not a team default.
  const [icebreaker, setIcebreaker] = useState(false);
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
    api<(RetrospectiveSummary & InTeam & AsyncListed)[]>('GET', `/api/retrospectives?${teamFilter.query}`).then(
      setRetrospectives,
      () => setRetrospectives([]),
    );
  }, [teamFilter.query]);

  useEffect(() => {
    if (!archived) load();
  }, [archived, load]);

  const moveTo = async (id: string, teamId: string | null) => {
    await errorMessage(api('POST', `/api/retrospectives/${id}/team`, { teamId }));
    load();
  };

  // The board, votes and privacy of the team where it has its own, otherwise the organisation's.
  useEffect(() => {
    if (archived) return;
    api<{ template: string; votes: number; isPrivate?: boolean }>(
      'GET',
      `/api/retrospectives/start-defaults?team=${startIn}`,
    ).then(
      (result) => {
        setTemplate(result.template);
        setVotes(result.votes);
        setIsPrivate(Boolean(result.isPrivate));
      },
      () => {},
    );
  }, [archived, startIn]);

  const changeCustom = (index: number, field: 'name' | 'prompt', value: string) =>
    setCustom((columns) =>
      columns.map((column, at) => (at === index ? { ...column, [field]: value } : column)),
    );

  if (archived) {
    return (
      <ArchivedMeetings
        listPath="/api/retrospectives"
        openPath={(id) => `/retrospectives/${id}`}
        backTo="/retrospectives"
        backLabel={t('allRetrospectives')}
        title={t('list.archived')}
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
          className="w-full sm:w-96"
          collapseOptions
          label={t('start.label')}
          placeholder={t('start.placeholder')}
          submitLabel={t('start.submit')}
          disabled={!asyncStart.valid}
          action={async (name) => {
            try {
              const retrospective = await api<{ id: string }>('POST', '/api/retrospectives', {
                name,
                votesPerPerson: votes,
                template,
                icebreaker,
                isPrivate: canStartPrivate ? isPrivate : false,
                ...startTeam(startIn),
                ...asyncStart.body,
                ...(isCustom ? { columns: custom } : {}),
              });
              navigate(`/retrospectives/${retrospective.id}`);
            } catch (failure) {
              return (failure as Error).message;
            }
          }}
        >
          <TeamPicker id="retro-team" teams={teams} value={startIn} onChange={setStartIn} />
          {asyncStart.fields}
          <div className="flex items-center gap-2 pt-1">
            <Label htmlFor="votes-per-person" className="text-sm font-normal text-muted-foreground">
              {t('start.votesEach')}
            </Label>
            <Input
              id="votes-per-person"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_RETRO_VOTES}
              className="w-20"
              value={votes}
              onChange={(event) => setVotes(Number(event.target.value) || DEFAULT_RETRO_VOTES)}
            />
          </div>
          <div className="flex items-center gap-2 pt-1">
            <Checkbox
              id="retro-icebreaker"
              checked={icebreaker}
              onCheckedChange={(checked) => setIcebreaker(checked === true)}
            />
            <Label htmlFor="retro-icebreaker" className="text-sm font-normal text-muted-foreground">
              {t('start.icebreaker')}
            </Label>
          </div>
          {canStartPrivate && (
            <div className="flex items-center gap-2 pt-1">
              <Checkbox
                id="retro-private"
                checked={isPrivate}
                onCheckedChange={(checked) => setIsPrivate(checked === true)}
              />
              <Label htmlFor="retro-private" className="text-sm font-normal text-muted-foreground">
                {t('start.private')}
              </Label>
            </div>
          )}
          <div className="space-y-2 pt-1">
            <TemplatePicker label={t('start.board')} value={template} onChange={setTemplate} />
            {isCustom && (
              <div className="space-y-3">
                {custom.map((column, index) => (
                  <div key={index} className="flex items-start gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <Input
                        aria-label={t('start.columnName', { number: index + 1 })}
                        placeholder={t('start.columnPlaceholder', { number: index + 1 })}
                        value={column.name}
                        maxLength={MAX_RETRO_COLUMN_NAME}
                        required
                        onChange={(event) => changeCustom(index, 'name', event.target.value)}
                      />
                      <Input
                        aria-label={t('start.columnPrompt', { number: index + 1 })}
                        placeholder={t('start.promptPlaceholder')}
                        value={column.prompt}
                        maxLength={MAX_RETRO_COLUMN_PROMPT}
                        onChange={(event) => changeCustom(index, 'prompt', event.target.value)}
                      />
                    </div>
                    {custom.length > MIN_RETRO_COLUMNS && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('start.removeColumn', { number: index + 1 })}
                        onClick={() => setCustom((columns) => columns.filter((_, at) => at !== index))}
                      >
                        <X />
                      </Button>
                    )}
                  </div>
                ))}
                {custom.length < MAX_RETRO_COLUMNS && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setCustom((columns) => [...columns, { name: '', prompt: '' }])}
                  >
                    <Plus />
                    {t('start.addColumn')}
                  </Button>
                )}
              </div>
            )}
          </div>
        </InlineForm>
      </PageHeader>

      <ScheduledList kind="retrospective" query={teamFilter.query} />

      <section aria-labelledby="retrospectives-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 id="retrospectives-heading" className="font-semibold">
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
              to="/retrospectives?archived"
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
        {retrospectives?.length === 0 && (
          <p className="rounded-lg border border-dashed px-4 py-10 text-center text-muted-foreground">
            {teamFilter.filter !== 'all'
              ? t('list.emptyTeam')
              : t('list.empty')}
          </p>
        )}
        {retrospectives && retrospectives.length > 0 && (
          <MeetingList>
            {retrospectives.map((retrospective) => (
              <MeetingRow
                key={retrospective.id}
                to={`/retrospectives/${retrospective.id}`}
                name={retrospective.name}
                badges={
                  <>
                    <Badge variant="secondary">{text.phase(retrospective.phase)}</Badge>
                    {retrospective.isPrivate && (
                      <Badge variant="secondary" className="gap-1">
                        <Lock aria-hidden className="size-3" />
                        {t('privacy.badge', { ns: 'meeting' })}
                      </Badge>
                    )}
                    <AsyncBadge
                      endsAt={retrospective.asyncEndsAt}
                      revealedAt={retrospective.asyncRevealedAt}
                    />
                  </>
                }
                date={{ at: retrospective.createdAt }}
                team={teamLabel(retrospective.teamId)}
                action={
                  <MeetingMenu
                    teams={teams}
                    teamId={retrospective.teamId}
                    meetingName={retrospective.name}
                    onMove={(teamId) => moveTo(retrospective.id, teamId)}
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
