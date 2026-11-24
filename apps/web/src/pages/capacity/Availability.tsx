import type { CapacityPerson } from '@openscrum/shared';
import { useTranslation } from 'react-i18next';
import { useOrganisation } from '../../organisation.ts';
import { useCapacityFormat } from './format.ts';
import { NumberInput } from './NumberInput.tsx';

/**
 * Everyone in the team, with the days they are away and the part of their time
 * that is on this team. People change their own row, and team admins, owners
 * and admins change every row; a row that the viewer cannot change is text.
 */
export function Availability({
  people,
  workingDays,
  onChange,
}: {
  people: CapacityPerson[];
  workingDays: number | null;
  onChange: (userId: string, daysAway: number, percent: number) => void;
}) {
  const { t } = useTranslation('capacity');
  const { num } = useCapacityFormat();
  const { user } = useOrganisation();

  if (people.length === 0) {
    return (
      <p className="rounded-lg border border-dashed px-4 py-8 text-center text-muted-foreground">
        {t('availability.nobody')}
      </p>
    );
  }

  return (
    <ul className="divide-y overflow-hidden rounded-lg border bg-card">
      {people.map((person) => {
        const available =
          workingDays === null ? null : Math.max(0, workingDays - person.daysAway) * (person.percent / 100);
        return (
          <li key={person.userId} className="space-y-2 px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <p className="min-w-0 flex-1 basis-40 font-medium wrap-anywhere">
                {person.name}
                {person.userId === user.id && <span className="font-normal text-muted-foreground"> {t('availability.you')}</span>}
              </p>
              {person.canEdit ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <label className="flex items-center gap-2 text-sm">
                    <span className="text-muted-foreground">{t('availability.daysAway')}</span>
                    <NumberInput
                      label={t('availability.daysAwayFor', { name: person.name })}
                      className="w-24"
                      value={person.daysAway}
                      step={0.5}
                      max={366}
                      onCommit={(days) => onChange(person.userId, days ?? 0, person.percent)}
                    />
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <span className="text-muted-foreground">{t('availability.onThisTeam')}</span>
                    <NumberInput
                      label={t('availability.percentageFor', { name: person.name })}
                      className="w-24"
                      value={person.percent}
                      max={100}
                      onCommit={(percent) => onChange(person.userId, person.daysAway, percent ?? 100)}
                    />
                    <span aria-hidden className="text-muted-foreground">
                      %
                    </span>
                  </label>
                </div>
              ) : (
                <p className="text-sm">
                  {t('availability.away', {
                    count: person.daysAway,
                    days: num(person.daysAway),
                    percent: person.percent,
                  })}
                </p>
              )}
            </div>
            {available !== null && workingDays !== null && (
              <p className="text-sm text-muted-foreground">
                {t(person.percent === 100 ? 'availability.available' : 'availability.availablePartTime', {
                  count: available,
                  available: num(available),
                  days: num(Math.max(0, workingDays - person.daysAway)),
                  workingDays,
                  percent: person.percent,
                })}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
