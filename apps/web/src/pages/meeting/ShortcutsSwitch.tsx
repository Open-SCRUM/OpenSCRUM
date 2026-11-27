import { useTranslation } from 'react-i18next';
import { Checkbox } from '@/components/ui/checkbox';
import { setShortcutsOn, useShortcutsOn } from './shortcuts.ts';

/**
 * Turns single-key shortcuts in meetings on or off in this browser (WCAG
 * 2.1.4; see useShortcuts). On the Account page for members, and under the
 * deck for a guest, who has no account page.
 */
export function ShortcutsSwitch() {
  const { t } = useTranslation('settings');
  const on = useShortcutsOn();
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm">
      <Checkbox checked={on} onCheckedChange={(checked) => setShortcutsOn(checked === true)} />
      <span>{t('shortcuts.label')}</span>
    </label>
  );
}
