import type { Team, TeamsInfo } from '@openscrum/shared';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.ts';
import { useOrganisation } from '../../organisation.ts';

/** What a list of meetings adds to each one when teams exist. */
export type InTeam = { teamId: string | null };

/** What a team is called in a list: its key if it has one, otherwise its name. */
export const teamLabel = (team: Team) => team.key ?? team.name;

/**
 * The organisation's teams, and the team a new meeting should start in. Empty
 * until loaded, and for an organisation that does not use teams.
 */
export function useTeams() {
  const [info, setInfo] = useState<TeamsInfo>();

  const reload = useCallback(
    () =>
      api<TeamsInfo>('GET', '/api/teams').then(setInfo, () =>
        setInfo({ teams: [], defaultTeamId: null }),
      ),
    [],
  );

  useEffect(() => {
    reload();
  }, [reload]);

  return {
    teams: info?.teams ?? [],
    defaultTeamId: info?.defaultTeamId ?? null,
    /** Whether the teams have loaded, or failed to. */
    loaded: info !== undefined,
    reload,
  };
}

/**
 * The team to start a meeting in: whatever the person picked, otherwise the
 * server's default. An empty string is the whole organisation.
 */
export function useStartTeam(defaultTeamId: string | null) {
  const [picked, setPicked] = useState<string>();
  return [picked ?? defaultTeamId ?? '', setPicked] as const;
}

/** The body fields that put a new meeting in a team; nothing for the whole organisation. */
export const startTeam = (teamId: string) => (teamId ? { teamId } : {});

const filterKey = (userId: string, organisationId: string) =>
  `openscrum.teamFilter.${organisationId}.${userId}`;

/**
 * Which meetings a list shows: 'all', 'mine' (the person's teams) or a team's
 * id. It is remembered for this person on this browser, and forgotten when the
 * team it names is gone.
 */
export function useTeamFilter(teams: Team[]) {
  const { user, organisation } = useOrganisation();
  const key = filterKey(user.id, organisation.id);
  const [stored, setStored] = useState(() => {
    try {
      return localStorage.getItem(key) ?? 'all';
    } catch {
      return 'all';
    }
  });
  const filter =
    stored === 'all' || stored === 'mine' || teams.some((team) => team.id === stored)
      ? stored
      : 'all';

  const change = (value: string) => {
    setStored(value);
    try {
      localStorage.setItem(key, value);
    } catch {
      // The choice just is not remembered.
    }
  };

  /** The `team` query parameter for the list, or nothing for all of them. */
  const query = filter === 'all' ? '' : `team=${filter}`;
  return { filter, change, query };
}
