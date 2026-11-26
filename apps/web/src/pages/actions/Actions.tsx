import {
  ACTION_ITEM_STATUSES,
  type ActionItemList,
  type ActionItemStatus,
  type ActionReminders,
} from '@openscrum/shared';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api, errorMessage } from '../../api.ts';
import { useOrganisation } from '../../organisation.ts';
import { ErrorMessage, PageHeader } from '../../ui.tsx';
import { useTeams } from '../teams/useTeams.ts';
import { ActionItemRow } from './ActionItemRow.tsx';
import { SendControls } from './Sending.tsx';

type StatusFilter = ActionItemStatus | 'all';
const STATUS_FILTERS: StatusFilter[] = [...ACTION_ITEM_STATUSES, 'all'];

/**
 * A team's action list: every action item of its retrospectives, health checks
 * and stand-ups, which stays until it is done or dropped. Without a team it is
 * the list of the meetings that belong to no team. It can be filtered by owner
 * and by status, and the filters are in the address, so that a link (such as
 * the one in the reminder email) opens the list as it was.
 */
export function Actions() {
  const { t } = useTranslation('actions');
  const id = useId();
  const { user } = useOrganisation();
  const { teams } = useTeams();
  const [params, setParams] = useSearchParams();
  const team = params.get('team') ?? '';
  const owner = params.get('owner') ?? '';
  const status = (STATUS_FILTERS.find((entry) => entry === params.get('status')) ?? 'open') as StatusFilter;
  const [list, setList] = useState<ActionItemList | null>();
  const [error, setError] = useState<string>();
  const [reminders, setReminders] = useState<ActionReminders>();

  const query = new URLSearchParams({
    ...(team && { team }),
    ...(owner && { owner }),
    status,
  }).toString();
  const load = useCallback(
    () => api<ActionItemList>('GET', `/api/action-items?${query}`).then(setList, () => setList(null)),
    [query],
  );
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    api<ActionReminders>('GET', '/api/action-items/reminders').then(setReminders, () => undefined);
  }, []);

  /** Changes one filter in the address, leaving out one that is back to its default. */
  const filter = (name: 'team' | 'owner' | 'status', value: string) => {
    const next = new URLSearchParams(params);
    if (value && !(name === 'status' && value === 'open')) next.set(name, value);
    else next.delete(name);
    // Someone in one team's list may not be in another's.
    if (name === 'team') next.delete('owner');
    setParams(next, { replace: true });
  };

  const turnReminders = async (on: boolean) => {
    const failure = await errorMessage(api('PUT', '/api/action-items/reminders', { on }));
    setError(failure);
    if (!failure) setReminders({ on });
  };

  const others = (list?.owners ?? []).filter((person) => person.userId !== user.id);

  return (
    <div>
      <PageHeader title={t('title')} description={t('description')} />

      <div className="mb-6 flex flex-wrap items-end gap-4">
        {teams.length > 0 && (
          <div className="space-y-2">
            <Label htmlFor={`${id}-team`}>{t('filters.team')}</Label>
            <NativeSelect
              id={`${id}-team`}
              className="w-56"
              value={team}
              onChange={(event) => filter('team', event.target.value)}
            >
              <NativeSelectOption value="">{t('filters.noTeam')}</NativeSelectOption>
              {teams.map((entry) => (
                <NativeSelectOption key={entry.id} value={entry.id}>
                  {entry.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor={`${id}-owner`}>{t('filters.owner')}</Label>
          <NativeSelect
            id={`${id}-owner`}
            className="w-56"
            value={owner}
            onChange={(event) => filter('owner', event.target.value)}
          >
            <NativeSelectOption value="">{t('filters.anyone')}</NativeSelectOption>
            <NativeSelectOption value={user.id}>{t('filters.me')}</NativeSelectOption>
            <NativeSelectOption value="none">{t('noOwner')}</NativeSelectOption>
            {others.map((person) => (
              <NativeSelectOption key={person.userId} value={person.userId}>
                {person.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-status`}>{t('filters.status')}</Label>
          <NativeSelect
            id={`${id}-status`}
            className="w-40"
            value={status}
            onChange={(event) => filter('status', event.target.value)}
          >
            {STATUS_FILTERS.map((entry) => (
              <NativeSelectOption key={entry} value={entry}>
                {t(`status.${entry}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>

      <ErrorMessage>{error}</ErrorMessage>
      {list === null ? (
        <p className="text-muted-foreground">{t('notLoaded')}</p>
      ) : list === undefined ? null : list.items.length === 0 ? (
        <p className="text-muted-foreground">{owner || status !== 'open' ? t('noneMatch') : t('none')}</p>
      ) : (
        <ul aria-label={t('title')} className="divide-y overflow-hidden rounded-lg border bg-card">
          {list.items.map((item) => (
            <ActionItemRow
              key={`${item.kind}:${item.id}`}
              item={item}
              owners={list.owners}
              canChange
              showMeeting
              onChanged={load}
              onError={setError}
            >
              {/* Items are sent from their meeting; here, where one went. */}
              {item.sent && <SendControls item={item} sendTo={[]} onSend={() => {}} />}
            </ActionItemRow>
          ))}
        </ul>
      )}

      {reminders && (
        <div className="mt-10 flex items-start gap-3">
          <Checkbox
            id={`${id}-reminders`}
            className="mt-0.5"
            checked={reminders.on}
            onCheckedChange={(checked) => turnReminders(checked === true)}
          />
          <div className="space-y-1">
            <Label htmlFor={`${id}-reminders`}>{t('reminders.label')}</Label>
            <p className="text-sm text-muted-foreground">{t('reminders.hint')}</p>
          </div>
        </div>
      )}
    </div>
  );
}
