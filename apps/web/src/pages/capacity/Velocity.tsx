import {
  averageVelocity,
  trackerNames,
  type CapacityState,
  type CapacityTrackerData,
} from '@openscrum/shared';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '../../ui.tsx';
import { useCapacityFormat } from './format.ts';
import { NumberInput } from './NumberInput.tsx';

/** What is read from the tracker: its data, an error, or nothing yet. */
export type TrackerRead = CapacityTrackerData | { error: string } | undefined;

/**
 * The velocity to plan with: the average of the last closed sprints, where a
 * typed-in number replaces the tracker's for that sprint; or the number typed
 * in for a team with no tracker, or with no closed sprint yet.
 */
export function velocityOf(state: CapacityState, read: TrackerRead): number | null {
  if (read && 'closed' in read && read.closed.length > 0) {
    return averageVelocity(read.closed.map((sprint, index) => state.velocityOverrides[index] ?? sprint.points));
  }
  return state.manualVelocity;
}

export function Velocity({
  state,
  read,
  onRetry,
  onSave,
}: {
  state: CapacityState;
  read: TrackerRead;
  onRetry: () => void;
  onSave: (settings: { velocityOverrides: (number | null)[]; manualVelocity: number | null }) => void;
}) {
  const { t } = useTranslation('capacity');
  const { num } = useCapacityFormat();
  const closed = read && 'closed' in read ? read.closed : [];
  const velocity = velocityOf(state, read);
  const canEdit = state.canEditSettings;

  return (
    <div className="space-y-4">
      {read && 'error' in read && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {state.provider
                ? t('velocity.readError', { tracker: trackerNames[state.provider], error: read.error })
                : read.error}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              {t('velocity.tryAgain')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {closed.length > 0 ? (
        <>
          <p className="text-sm text-muted-foreground">
            {t(canEdit ? 'velocity.closedEditable' : 'velocity.closed', {
              count: closed.length,
              tracker: state.provider ? trackerNames[state.provider] : t('theTracker'),
            })}
          </p>
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {closed.map((sprint, index) => {
              const typed = state.velocityOverrides[index] ?? null;
              return (
                <li key={sprint.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
                  <p className="min-w-0 flex-1 basis-40 font-medium wrap-anywhere">{sprint.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {t('velocity.completed', { count: sprint.points, value: num(sprint.points) })}
                  </p>
                  {canEdit ? (
                    <NumberInput
                      label={t('velocity.pointsFor', { name: sprint.name })}
                      className="w-28"
                      value={typed}
                      placeholder={num(sprint.points)}
                      step={0.5}
                      max={100000}
                      allowEmpty
                      onCommit={(value) => {
                        const overrides = closed.map((_, at) => (at === index ? value : (state.velocityOverrides[at] ?? null)));
                        onSave({ velocityOverrides: overrides, manualVelocity: state.manualVelocity });
                      }}
                    />
                  ) : (
                    typed !== null && <p className="text-sm">{t('velocity.using', { value: num(typed) })}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      ) : canEdit ? (
        <div className="space-y-2">
          <label className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-medium">{t('velocity.typeLabel')}</span>
            {/* Named by the words beside it, which are what is seen (2.5.3). */}
            <NumberInput
              className="w-28"
              value={state.manualVelocity}
              step={0.5}
              max={100000}
              allowEmpty
              onCommit={(value) => onSave({ velocityOverrides: state.velocityOverrides, manualVelocity: value })}
            />
          </label>
          <p className="text-sm text-muted-foreground">
            {state.provider && !(read && 'error' in read)
              ? t('velocity.hintNoClosed', { tracker: trackerNames[state.provider] })
              : state.kind === 'dates'
                ? t('velocity.hintDates')
                : t('velocity.hintType')}
          </p>
        </div>
      ) : (
        state.manualVelocity === null && (
          <p className="text-sm text-muted-foreground">{t('velocity.notEntered')}</p>
        )
      )}

      <p className="font-medium" role="status">
        {velocity === null
          ? t('velocity.none')
          : closed.length > 1
            ? t('velocity.average', { velocity: num(velocity) })
            : t('velocity.single', { velocity: num(velocity) })}
      </p>
    </div>
  );
}
