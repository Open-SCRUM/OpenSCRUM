import type { ActionOwner } from '@openscrum/shared';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

/**
 * The owner and the due day of a new action item, both optional, for the form
 * a meeting adds items with. They are sent as `ownerId` and `dueOn`.
 */
export function NewItemFields({ id, owners }: { id: string; owners: ActionOwner[] }) {
  const { t } = useTranslation('actions');
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={`${id}-owner`}>{t('owner')}</Label>
        <NativeSelect id={`${id}-owner`} name="ownerId" className="w-full">
          <NativeSelectOption value="">{t('noOwner')}</NativeSelectOption>
          {owners.map((person) => (
            <NativeSelectOption key={person.userId} value={person.userId}>
              {person.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-due`}>{t('dueDate')}</Label>
        <Input id={`${id}-due`} name="dueOn" type="date" />
      </div>
    </>
  );
}
