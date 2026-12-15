import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api, errorMessage } from '../api.ts';
import { useFormat } from '../i18n/index.ts';
import { ErrorMessage, Field, Section } from '../ui.tsx';

type Retention = {
  enabled: boolean;
  days: number;
  keepSkeleton: boolean;
  /** Optional number of days to keep audit log entries; null keeps them indefinitely. */
  auditRetentionDays: number | null;
  /** When this server next deletes old meetings; null when it is not scheduled. */
  nextRunAt: string | null;
};

/** The shortest time meetings can be kept for. */
const MIN_DAYS = 7;
const PRESETS = [30, 90, 180, 365];
const CUSTOM = 'custom';

/** Lets an owner or admin choose how long the organisation keeps its meetings. */
export function RetentionSetting() {
  const { t } = useTranslation('settings');
  const format = useFormat();
  // undefined while loading.
  const [saved, setSaved] = useState<Retention>();
  const [enabled, setEnabled] = useState(false);
  const [choice, setChoice] = useState(String(90));
  const [custom, setCustom] = useState('');
  const [keepSkeleton, setKeepSkeleton] = useState(false);
  const [auditEnabled, setAuditEnabled] = useState(false);
  const [auditChoice, setAuditChoice] = useState(String(365));
  const [auditCustom, setAuditCustom] = useState('');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  // How many meetings saving would delete, while the person is asked to confirm.
  const [toDelete, setToDelete] = useState<number>();

  const show = (retention: Retention) => {
    setSaved(retention);
    setEnabled(retention.enabled);
    setKeepSkeleton(retention.keepSkeleton);
    const preset = PRESETS.includes(retention.days);
    setChoice(preset ? String(retention.days) : CUSTOM);
    setCustom(preset ? '' : String(retention.days));
    const hasAuditWindow = retention.auditRetentionDays !== null;
    setAuditEnabled(hasAuditWindow);
    if (hasAuditWindow) {
      const auditPreset = PRESETS.includes(retention.auditRetentionDays!);
      setAuditChoice(auditPreset ? String(retention.auditRetentionDays) : CUSTOM);
      setAuditCustom(auditPreset ? '' : String(retention.auditRetentionDays));
    } else {
      setAuditChoice(String(365));
      setAuditCustom('');
    }
  };

  useEffect(() => {
    api<Retention>('GET', '/api/retention').then(show, (failure: Error) => setError(failure.message));
  }, []);

  if (!saved) return <Section title={t('retention.title')}><ErrorMessage>{error}</ErrorMessage></Section>;

  const days = choice === CUSTOM ? Number(custom) : Number(choice);
  const valid = Number.isInteger(days) && days >= MIN_DAYS && days <= 3650;
  const auditDaysNumber = auditChoice === CUSTOM ? Number(auditCustom) : Number(auditChoice);
  const auditValid = !auditEnabled || (Number.isInteger(auditDaysNumber) && auditDaysNumber >= MIN_DAYS && auditDaysNumber <= 3650);
  const nextAuditRetentionDays = auditEnabled ? auditDaysNumber : null;
  const changed =
    enabled !== saved.enabled ||
    (enabled && (days !== saved.days || keepSkeleton !== saved.keepSkeleton)) ||
    nextAuditRetentionDays !== saved.auditRetentionDays;

  const save = async () => {
    setSaving(true);
    setToDelete(undefined);
    const failure = await errorMessage(
      api('PUT', '/api/retention', {
        enabled,
        days,
        keepSkeleton,
        auditRetentionDays: nextAuditRetentionDays,
      }),
    );
    setError(failure);
    if (!failure) {
      show(await api<Retention>('GET', '/api/retention'));
    }
    setSaving(false);
  };

  // Turning deletion on, or making the period shorter, can delete meetings the
  // next time it runs, so say how many first.
  const review = async () => {
    const deletesMore =
      enabled && (!saved.enabled || days < saved.days || (saved.keepSkeleton && !keepSkeleton));
    if (!deletesMore) return save();
    setSaving(true);
    try {
      const { count } = await api<{ count: number }>(
        'GET',
        `/api/retention/preview?days=${days}&keepSkeleton=${keepSkeleton}`,
      );
      setError(undefined);
      if (count === 0) {
        setSaving(false);
        return save();
      }
      setToDelete(count);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setSaving(false);
  };

  return (
    <Section
      title={t('retention.title')}
      description={t('retention.description')}
    >
      <div className="max-w-md space-y-6">
        <label className="flex cursor-pointer items-start gap-2 text-sm">
          <Checkbox
            className="mt-0.5"
            checked={enabled}
            onCheckedChange={(checked) => setEnabled(checked === true)}
          />
          <span>{t('retention.enable')}</span>
        </label>

        {enabled && (
          <>
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="retention-days">
                  {t('retention.after')}
                </label>
                <NativeSelect
                  id="retention-days"
                  value={choice}
                  onChange={(event) => setChoice(event.target.value)}
                >
                  {PRESETS.map((preset) => (
                    <NativeSelectOption key={preset} value={String(preset)}>
                      {t('retention.days', { count: preset })}
                    </NativeSelectOption>
                  ))}
                  <NativeSelectOption value={CUSTOM}>{t('retention.anotherNumber')}</NativeSelectOption>
                </NativeSelect>
              </div>
              {choice === CUSTOM && (
                <Field
                  label={t('retention.numberOfDays')}
                  hint={t('retention.atLeast', { count: MIN_DAYS })}
                  type="number"
                  inputMode="numeric"
                  min={MIN_DAYS}
                  step={1}
                  value={custom}
                  onChange={(event) => setCustom(event.target.value)}
                />
              )}
            </div>

            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={keepSkeleton}
                onCheckedChange={(checked) => setKeepSkeleton(checked === true)}
              />
              <span>
                {t('retention.skeleton')}
                <span className="block text-muted-foreground">{t('retention.skeletonHint')}</span>
              </span>
            </label>

            {valid && (
              <p className="text-sm text-muted-foreground">
                {t(keepSkeleton ? 'retention.describeSkeleton' : 'retention.describeDelete', { count: days })}
              </p>
            )}
          </>
        )}

        <div className="space-y-4 border-t border-hairline pt-6">
          <label className="flex cursor-pointer items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={auditEnabled}
              onCheckedChange={(checked) => setAuditEnabled(checked === true)}
            />
            <span>
              {t('retention.auditEnable')}
              <span className="block text-muted-foreground">{t('retention.auditHint')}</span>
            </span>
          </label>

          {auditEnabled && (
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="audit-retention-days">
                  {t('retention.auditAfter')}
                </label>
                <NativeSelect
                  id="audit-retention-days"
                  value={auditChoice}
                  onChange={(event) => setAuditChoice(event.target.value)}
                >
                  {PRESETS.map((preset) => (
                    <NativeSelectOption key={preset} value={String(preset)}>
                      {t('retention.days', { count: preset })}
                    </NativeSelectOption>
                  ))}
                  <NativeSelectOption value={CUSTOM}>{t('retention.anotherNumber')}</NativeSelectOption>
                </NativeSelect>
              </div>
              {auditChoice === CUSTOM && (
                <Field
                  label={t('retention.numberOfDays')}
                  hint={t('retention.atLeast', { count: MIN_DAYS })}
                  type="number"
                  inputMode="numeric"
                  min={MIN_DAYS}
                  max={3650}
                  step={1}
                  value={auditCustom}
                  onChange={(event) => setAuditCustom(event.target.value)}
                />
              )}
              {auditValid && (
                <p className="text-sm text-muted-foreground">
                  {t('retention.describeAudit', { count: auditDaysNumber })}
                </p>
              )}
            </div>
          )}
        </div>

        {(saved.enabled || saved.auditRetentionDays !== null) && saved.nextRunAt && (
          <p className="text-sm text-muted-foreground">
            {t('retention.nextCleanUp', { when: format.dateTime(saved.nextRunAt) })}
          </p>
        )}
        {(saved.enabled || saved.auditRetentionDays !== null) && !saved.nextRunAt && (
          <p className="text-sm text-muted-foreground">{t('retention.dailyCleanUp')}</p>
        )}

        <ErrorMessage>{error}</ErrorMessage>
        <div className="flex gap-2">
          <Button disabled={!changed || (enabled && !valid) || !auditValid || saving} onClick={review}>
            {t('save')}
          </Button>
          <Button variant="ghost" disabled={!changed} onClick={() => show(saved)}>
            {t('undo')}
          </Button>
        </div>
      </div>

      <AlertDialog open={toDelete !== undefined} onOpenChange={(open) => !open && setToDelete(undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(keepSkeleton ? 'retention.confirmEmptyTitle' : 'retention.confirmDeleteTitle', {
                count: toDelete ?? 0,
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                keepSkeleton ? 'retention.confirmEmptyDescription' : 'retention.confirmDeleteDescription',
                { count: toDelete ?? 0, days },
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel', { ns: 'common' })}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={save}>
              {t('save')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  );
}
