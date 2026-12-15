import { standupDayOf, type ActionItem, type ActionOwner, type UpdateActionItem } from '@openscrum/shared';
import { RotateCcw, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '../../api.ts';
import { Button } from '../../ui.tsx';

/** Where an item's meeting is in the app. */
const meetingPaths: Record<ActionItem['kind'], string> = {
  retrospective: '/retrospectives',
  'health-check': '/health-checks',
  standup: '/standups',
  'sprint-review': '/sprint-reviews',
  'confidence-vote': '/confidence-votes',
};

/** Changes an item's status, owner or due day. Resolves with what went wrong, if anything. */
export const changeActionItem = (item: Pick<ActionItem, 'kind' | 'id'>, change: UpdateActionItem) =>
  errorMessage(api('POST', `/api/action-items/${item.kind}/${item.id}`, change));

/** A due day as people read it, such as "31 Jan", with the year when it is not this one. */
export function useDueDay() {
  const { i18n } = useTranslation();
  return (day: string) => {
    const [year, month, date] = day.split('-').map(Number) as [number, number, number];
    const at = new Date(Date.UTC(year, month - 1, date));
    return at.toLocaleDateString(i18n.language, {
      day: 'numeric',
      month: 'short',
      ...(year !== new Date().getFullYear() && { year: 'numeric' }),
      timeZone: 'UTC',
    });
  };
}

/**
 * One action item, wherever it is shown: the team's list, a retrospective, a
 * health check or a stand-up. Ticking it marks it done; it can be dropped
 * instead, opened again, and given an owner and a due day. `children` are the
 * meeting's own controls for it, such as sending it to a tracker. Without
 * `canChange` (a guest, an archived meeting) it is only read, and none of the
 * controls are there.
 */
export function ActionItemRow({
  item,
  owners,
  canChange,
  showMeeting = false,
  detail,
  onChanged,
  onError,
  children,
}: {
  item: ActionItem;
  /** Who it can be given to. */
  owners: ActionOwner[];
  canChange: boolean;
  /** Whether to say which meeting it came from, with a link to it. */
  showMeeting?: boolean;
  /** What else the meeting says about it, such as a health check's area. */
  detail?: string;
  /** Called once a change is saved, for a page that does not hear about changes by itself. */
  onChanged?: () => void;
  onError: (message: string | undefined) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation('actions');
  const dueDay = useDueDay();
  const open = item.status === 'open';
  const overdue = open && item.dueOn !== null && item.dueOn < standupDayOf(new Date());
  const save = async (change: UpdateActionItem) => {
    const failure = await changeActionItem(item, change);
    onError(failure);
    if (!failure) onChanged?.();
  };

  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3">
      <Checkbox
        className="mt-1"
        checked={item.status === 'done'}
        disabled={!canChange}
        aria-label={t('done', { title: item.title })}
        onCheckedChange={(checked) => save({ status: checked === true ? 'done' : 'open' })}
      />
      <div className="min-w-0 flex-1 space-y-1">
        <p className={cn('wrap-anywhere', !open && 'text-muted-foreground line-through')}>
          <span className="sr-only">{t(`statusLabel.${item.status}`)} </span>
          {item.title}
        </p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          {item.status === 'dropped' && <Badge variant="secondary">{t('status.dropped')}</Badge>}
          {detail && <span>{detail}</span>}
          {showMeeting && (
            <Link to={`${meetingPaths[item.kind]}/${item.meeting.id}`} className="underline-offset-4 hover:underline">
              {t(`from.${item.kind}`, { name: item.meeting.name })}
            </Link>
          )}
          {!canChange && item.owner && <span>{item.owner.name}</span>}
          {!canChange && item.dueOn && <span>{t('due', { day: dueDay(item.dueOn) })}</span>}
          {canChange && overdue && <span className="font-medium text-destructive">{t('overdue')}</span>}
        </p>
        {item.sendError && (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {t('notSent', { error: item.sendError })}
          </p>
        )}
      </div>
      {canChange && (
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <NativeSelect
            size="sm"
            className="w-40 pointer-coarse:[&>select]:h-10"
            aria-label={t('ownerOf', { title: item.title })}
            value={item.owner?.userId ?? ''}
            onChange={(event) => save({ ownerId: event.target.value || null })}
          >
            <NativeSelectOption value="">{t('noOwner')}</NativeSelectOption>
            {/* Someone who can no longer be chosen still shows while they own it. */}
            {item.owner && !owners.some((person) => person.userId === item.owner!.userId) && (
              <NativeSelectOption value={item.owner.userId}>{item.owner.name}</NativeSelectOption>
            )}
            {owners.map((person) => (
              <NativeSelectOption key={person.userId} value={person.userId}>
                {person.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Input
            type="date"
            className="h-8 w-40 pointer-coarse:h-10"
            aria-label={t('dueOf', { title: item.title })}
            // Keyed by the day, so that a change from someone else shows up.
            key={item.dueOn ?? ''}
            defaultValue={item.dueOn ?? ''}
            onBlur={(event) => {
              const value = event.target.value || null;
              if (value !== item.dueOn) void save({ dueOn: value });
            }}
          />
          {open ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('dropLabel', { title: item.title })}
              onClick={() => save({ status: 'dropped' })}
            >
              <X />
              {t('drop')}
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('reopenLabel', { title: item.title })}
              onClick={() => save({ status: 'open' })}
            >
              <RotateCcw />
              {t('reopen')}
            </Button>
          )}
          {children}
        </div>
      )}
      {!canChange && children}
    </li>
  );
}
