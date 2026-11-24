import {
  MAX_STANDUP_BLOCKER_LENGTH,
  type StandupPerson,
  type StandupState,
} from '@openscrum/shared';
import { ExternalLink, ListChecks, X } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button as UiButton } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';
import { Form } from '../../ui.tsx';

/**
 * The field a blocker is raised with. A person's own update has no box of its
 * own for blockers: it takes them here, so that they are written once.
 */
export const BLOCKER_FIELD_ID = 'standup-blocker';

/**
 * The blockers raised today, collected into one list for the end of the
 * stand-up, and the action items made from them. Anyone can raise a blocker;
 * `canChange` is false for a day that is over or a stand-up that is archived.
 */
export function StandupBlockers({
  state,
  userId,
  canChange,
  send,
}: {
  state: StandupState;
  userId: string;
  canChange: boolean;
  /** Sends a change to the server. The new state arrives over the WebSocket. */
  send: (method: 'POST' | 'DELETE', path: string, body?: object) => Promise<string | undefined>;
}) {
  const { t } = useTranslation('standups');
  const id = useId();
  const me = state.people.find((person) => person.userId === userId);
  const myIssues = me?.issues ?? [];
  /** The raiser, whoever started the stand-up, its facilitator and admins can take a blocker away. */
  const canRemove = (blocker: StandupState['blockers'][number]) =>
    blocker.userId === userId || state.canDelete || state.facilitatorId === userId;
  const members = state.people.filter(
    (person): person is StandupPerson & { userId: string } => person.userId !== null,
  );

  return (
    <section aria-labelledby={`${id}-blockers`} className="space-y-3">
      <h2 id={`${id}-blockers`} className="text-xl font-semibold">
        {t('blockers.title')}
      </h2>
      {state.blockers.length === 0 ? (
        <p className="text-muted-foreground">
          {canChange ? t('blockers.none') : t('blockers.noneRead')}
        </p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-lg border bg-card">
          {state.blockers.map((blocker) => (
            <li key={blocker.id} className="flex flex-wrap items-start gap-x-3 gap-y-2 p-3 sm:px-4">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="wrap-anywhere">{blocker.text}</p>
                <p className="text-sm text-muted-foreground">
                  {blocker.name}
                  {blocker.issue && (
                    <>
                      {' · '}
                      <a
                        href={blocker.issue.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 underline-offset-2 hover:underline"
                      >
                        {blocker.issue.key}
                        <ExternalLink aria-hidden className="size-3" />
                        <span className="sr-only">{t('blockers.opensIssue')}</span>
                      </a>
                    </>
                  )}
                </p>
              </div>
              {blocker.actionId ? (
                <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
                  <ListChecks aria-hidden className="size-4" />
                  {t('blockers.actionItem')}
                </span>
              ) : (
                canChange && (
                  <UiButton
                    size="sm"
                    variant="outline"
                    onClick={() => send('POST', `blockers/${blocker.id}/action`, {})}
                  >
                    <ListChecks />
                    {t('blockers.makeAction')}
                    <span className="sr-only">{t('blockers.makeActionFor', { text: blocker.text })}</span>
                  </UiButton>
                )
              )}
              {canChange && canRemove(blocker) && (
                <UiButton
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('blockers.remove', { text: blocker.text })}
                  onClick={() => send('DELETE', `blockers/${blocker.id}`)}
                >
                  <X />
                </UiButton>
              )}
            </li>
          ))}
        </ul>
      )}

      {canChange && (
        <Form
          className="max-w-xl space-y-3"
          submitLabel={t('blockers.raise')}
          action={(values) =>
            // The day is sent so that a page left open past midnight is refused, not written into the new day.
            send('POST', 'blockers', {
              day: state.day,
              text: values.text,
              pickId: values.pickId || null,
            })
          }
        >
          <div className="space-y-2">
            <Label htmlFor={BLOCKER_FIELD_ID}>{t('blockers.label')}</Label>
            <Input
              id={BLOCKER_FIELD_ID}
              name="text"
              required
              maxLength={MAX_STANDUP_BLOCKER_LENGTH}
              placeholder={t('blockers.placeholder')}
            />
          </div>
          {myIssues.length > 0 && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-issue`}>{t('blockers.aboutIssue')}</Label>
              <NativeSelect id={`${id}-issue`} name="pickId" className="w-full">
                <NativeSelectOption value="">{t('blockers.noIssue')}</NativeSelectOption>
                {myIssues.map((issue) => (
                  <NativeSelectOption key={issue.pickId} value={issue.pickId}>
                    {issue.key} {issue.title}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          )}
        </Form>
      )}

      <div className="space-y-3 pt-6">
        <h2 id={`${id}-actions`} className="text-xl font-semibold">
          {t('blockers.actionsTitle')}
        </h2>
        {state.actions.length === 0 ? (
          <p className="text-muted-foreground">{t('blockers.noActions')}</p>
        ) : (
          <ul aria-labelledby={`${id}-actions`} className="divide-y overflow-hidden rounded-lg border bg-card">
            {state.actions.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3 sm:px-4">
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
                  <Checkbox
                    className="mt-1"
                    checked={item.done}
                    disabled={state.archived}
                    onCheckedChange={(checked) =>
                      send('POST', `actions/${item.id}/done`, { done: checked === true })
                    }
                  />
                  <span className={cn('wrap-anywhere', item.done && 'text-muted-foreground line-through')}>
                    <span className="sr-only">{item.done ? t('blockers.done') : t('blockers.notDone')} </span>
                    {item.title}
                  </span>
                </label>
                {state.archived ? (
                  item.owner && <span className="text-sm text-muted-foreground">{item.owner.name}</span>
                ) : (
                  <>
                    <NativeSelect
                      size="sm"
                      className="w-40 pointer-coarse:[&>select]:h-10"
                      aria-label={t('blockers.ownerOf', { title: item.title })}
                      value={item.owner?.userId ?? ''}
                      onChange={(event) =>
                        send('POST', `actions/${item.id}/owner`, { ownerId: event.target.value || null })
                      }
                    >
                      <NativeSelectOption value="">{t('blockers.noOwner')}</NativeSelectOption>
                      {item.owner && !members.some((person) => person.userId === item.owner!.userId) && (
                        <NativeSelectOption value={item.owner.userId}>{item.owner.name}</NativeSelectOption>
                      )}
                      {members.map((person) => (
                        <NativeSelectOption key={person.userId} value={person.userId}>
                          {person.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                    <UiButton
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t('blockers.removeAction', { title: item.title })}
                      onClick={() => send('DELETE', `actions/${item.id}`)}
                    >
                      <X />
                    </UiButton>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
