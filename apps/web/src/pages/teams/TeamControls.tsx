import type { Team } from '@openscrum/shared';
import { Ellipsis } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { teamLabel } from './useTeams.ts';

/**
 * Where a new meeting starts: one of the teams or the whole organisation. It
 * is left out for an organisation without teams.
 */
export function TeamPicker({
  id,
  teams,
  value,
  onChange,
}: {
  id: string;
  teams: Team[];
  value: string;
  onChange: (teamId: string) => void;
}) {
  const { t } = useTranslation('team');
  if (teams.length === 0) return null;
  return (
    <div className="space-y-2 pt-1">
      <Label htmlFor={id} className="text-sm font-normal text-muted-foreground">
        {t('picker.team')}
      </Label>
      <NativeSelect
        id={id}
        className="w-full"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{t('wholeOrganisation')}</option>
        {teams.map((team) => (
          <option key={team.id} value={team.id}>
            {team.name}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

/** Narrows a list of meetings to a team's or to the person's teams. Left out without teams. */
export function TeamFilter({
  teams,
  value,
  onChange,
}: {
  teams: Team[];
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation('team');
  if (teams.length === 0) return null;
  return (
    <NativeSelect
      size="sm"
      className="max-w-48 pointer-coarse:[&>select]:h-10"
      aria-label={t('filter.label')}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="all">{t('filter.all')}</option>
      <option value="mine">{t('filter.mine')}</option>
      {teams.map((team) => (
        <option key={team.id} value={team.id}>
          {team.name}
        </option>
      ))}
    </NativeSelect>
  );
}

/**
 * What a list calls a meeting's team, as quiet text: the team's key or name,
 * or "Organisation". Nothing for an organisation without teams.
 */
export function useTeamLabel(teams: Team[]) {
  const { t } = useTranslation('team');
  return (teamId: string | null) => {
    if (teams.length === 0) return undefined;
    const team = teams.find((each) => each.id === teamId);
    return team ? teamLabel(team) : t('meeting.organisation');
  };
}

/**
 * A meeting's row menu in a list, which moves it to another team. Left out
 * without teams.
 */
export function MeetingMenu({
  teams,
  teamId,
  meetingName,
  onMove,
}: {
  teams: Team[];
  teamId: string | null;
  meetingName: string;
  onMove: (teamId: string | null) => void;
}) {
  const { t } = useTranslation('team');
  if (teams.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          // The row it sits in is raised on hover, so its own hover goes one step further.
          className="text-fg-muted hover:bg-hairline aria-expanded:bg-hairline"
          aria-label={t('meeting.menuFor', { name: meetingName })}
        >
          <Ellipsis aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs text-fg-muted">
          {t('meeting.changeTeam')}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={teamId ?? ''}
          onValueChange={(value) => onMove(value || null)}
        >
          <DropdownMenuRadioItem value="">{t('wholeOrganisation')}</DropdownMenuRadioItem>
          {teams.map((each) => (
            <DropdownMenuRadioItem key={each.id} value={each.id}>
              <span className="truncate">{each.name}</span>
              {each.key && <span className="ml-auto text-xs text-fg-muted">{each.key}</span>}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
