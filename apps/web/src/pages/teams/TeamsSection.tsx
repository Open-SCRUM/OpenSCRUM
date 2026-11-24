import type { Team } from '@openscrum/shared';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { api, errorMessage } from '../../api.ts';
import { useOrganisation } from '../../organisation.ts';
import { Button, ConfirmButton, ErrorMessage, Form, Section } from '../../ui.tsx';
import { useTeams } from './useTeams.ts';

const rowClass = 'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3';

/** One team: its members, and for those who may, changing them or the team itself. */
function TeamRow({ team, onChange }: { team: Team; onChange: () => Promise<unknown> }) {
  const { t } = useTranslation('team');
  const { organisation } = useOrganisation();
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState(false);
  const inTeam = new Set(team.members.map((person) => person.userId));
  const others = organisation.members.filter((member) => !inTeam.has(member.userId));

  /** Runs a change, shows what went wrong if anything did, and reloads the teams. */
  const run = async (request: Promise<unknown>) => {
    setError(await errorMessage(request));
    await onChange();
  };
  const base = `/api/teams/${team.id}`;

  return (
    <li>
      <details className="group">
        <summary
          className={`${rowClass} cursor-pointer list-none outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&::-webkit-details-marker]:hidden`}
        >
          <span className="flex min-w-0 grow basis-48 items-center gap-2">
            <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
            <span className="font-medium wrap-anywhere">{team.name}</span>
            {team.key && <Badge variant="secondary">{team.key}</Badge>}
          </span>
          <span className="text-sm text-muted-foreground">
            {t('people', { count: team.members.length })}
          </span>
        </summary>

        <div className="space-y-4 border-t bg-muted/30 px-4 py-4">
          <ErrorMessage>{error}</ErrorMessage>

          {team.members.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('teams.empty')}</p>
          ) : (
            <ul className="divide-y rounded-lg border bg-card">
              {team.members.map((person) => (
                <li key={person.userId} className={rowClass}>
                  <span className="min-w-0 grow basis-48 wrap-anywhere">{person.name}</span>
                  <div className="flex items-center gap-1">
                    {team.canManage ? (
                      // Only owners and admins choose who the team admins are.
                      <NativeSelect
                        size="sm"
                        className="pointer-coarse:[&>select]:h-10"
                        aria-label={t('teams.roleOf', { person: person.name, team: team.name })}
                        value={person.role}
                        onChange={(event) =>
                          run(
                            api('PUT', `${base}/members/${person.userId}`, {
                              role: event.target.value,
                            }),
                          )
                        }
                      >
                        <option value="member">{t('roles.member')}</option>
                        <option value="admin">{t('roles.teamAdmin')}</option>
                      </NativeSelect>
                    ) : (
                      person.role === 'admin' && <Badge variant="secondary">{t('roles.teamAdmin')}</Badge>
                    )}
                    {team.canManageMembers && (team.canManage || person.role !== 'admin') && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive"
                        aria-label={t('teams.removeFrom', { person: person.name, team: team.name })}
                        onClick={() => run(api('DELETE', `${base}/members/${person.userId}`))}
                      >
                        {t('members.remove')}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {team.canManageMembers && others.length > 0 && (
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const userId = String(new FormData(event.currentTarget).get('userId') ?? '');
                if (userId) run(api('PUT', `${base}/members/${userId}`, {}));
              }}
            >
              <NativeSelect
                name="userId"
                className="min-w-0 flex-1 pointer-coarse:[&>select]:h-10"
                aria-label={t('teams.addTo', { team: team.name })}
                defaultValue=""
              >
                <option value="" disabled>
                  {t('teams.addSomeone')}
                </option>
                {others.map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.user.name}
                  </option>
                ))}
              </NativeSelect>
              <Button type="submit" variant="outline" size="sm" className="pointer-coarse:h-10">
                {t('teams.add')}
              </Button>
            </form>
          )}

          {team.canManageSettings && (
            <p className="text-sm">
              <Trans
                t={t}
                i18nKey="teams.settingsLink"
                components={{
                  a: (
                    <Link
                      className="text-brand-text underline underline-offset-4"
                      to={`/team/${team.id}/settings`}
                    />
                  ),
                  muted: <span className="text-muted-foreground" />,
                }}
              />
            </p>
          )}

          {team.canManage && (
            <div className="space-y-3 border-t pt-4">
              {editing ? (
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    const failure = await errorMessage(
                      api('PUT', base, {
                        name: String(data.get('name') ?? ''),
                        key: String(data.get('key') ?? '').trim() || null,
                      }),
                    );
                    setError(failure);
                    if (!failure) setEditing(false);
                    await onChange();
                  }}
                >
                  <div className="min-w-40 grow basis-48 space-y-1">
                    <Label htmlFor={`name-${team.id}`}>{t('name', { ns: 'common' })}</Label>
                    <Input id={`name-${team.id}`} name="name" defaultValue={team.name} required />
                  </div>
                  <div className="w-28 space-y-1">
                    <Label htmlFor={`key-${team.id}`}>{t('teams.key')}</Label>
                    <Input
                      id={`key-${team.id}`}
                      name="key"
                      defaultValue={team.key ?? ''}
                      // i18n-ignore: an example key, the same in every language
                      placeholder="WEB"
                      maxLength={10}
                    />
                  </div>
                  <Button type="submit" size="sm">
                    {t('teams.save')}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
                    {t('cancel', { ns: 'common' })}
                  </Button>
                </form>
              ) : (
                <div className="flex gap-1">
                  <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                    {t('teams.rename')}
                  </Button>
                  <ConfirmButton
                    tone="destructive"
                    className="text-destructive"
                    title={t('teams.deleteTitle', { name: team.name })}
                    description={t('teams.deleteDescription', { organisation: organisation.name })}
                    confirmLabel={t('teams.delete')}
                    onConfirm={() => run(api('DELETE', base))}
                  >
                    {t('teams.delete')}
                  </ConfirmButton>
                </div>
              )}
            </div>
          )}
        </div>
      </details>
    </li>
  );
}

/**
 * The organisation's teams. An organisation without teams shows this only to
 * owners and admins, who create the first one; everyone else sees nothing new.
 */
export function TeamsSection() {
  const { t } = useTranslation('team');
  const { canManage } = useOrganisation();
  const { teams, reload } = useTeams();
  if (teams.length === 0 && !canManage) return null;

  return (
    <Section
      title={t('teams.title')}
      description={t('teams.description')}
    >
      <div className="space-y-6">
        {teams.length > 0 && (
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {teams.map((team) => (
              <TeamRow key={team.id} team={team} onChange={reload} />
            ))}
          </ul>
        )}

        {canManage && (
          <Form
            className="flex flex-wrap items-end gap-2"
            submitLabel={t('teams.create')}
            action={async ({ name = '', key = '' }) => {
              const failure = await errorMessage(
                api('POST', '/api/teams', { name, key: key.trim() || null }),
              );
              await reload();
              return failure;
            }}
          >
            <div className="min-w-40 grow basis-48 space-y-1">
              <Label htmlFor="new-team-name">{t('teams.name')}</Label>
              <Input id="new-team-name" name="name" placeholder={t('teams.namePlaceholder')} required />
            </div>
            <div className="w-28 space-y-1">
              <Label htmlFor="new-team-key">{t('teams.keyOptional')}</Label>
              {/* i18n-ignore: an example key, the same in every language */}
              <Input id="new-team-key" name="key" placeholder="WEB" maxLength={10} />
            </div>
          </Form>
        )}
      </div>
    </Section>
  );
}
