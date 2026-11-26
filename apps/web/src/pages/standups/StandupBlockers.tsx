import { MAX_STANDUP_BLOCKER_LENGTH, type ActionItemList, type StandupState } from '@openscrum/shared';
import { ExternalLink, ListChecks, X } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button as UiButton } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api } from '../../api.ts';
import { ErrorMessage, Form } from '../../ui.tsx';
import { ActionItemRow } from '../actions/ActionItemRow.tsx';
import { RemoveButton } from '../actions/Sending.tsx';
import { ActionListLink } from '../actions/TeamActions.tsx';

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

  // The stand-up's action items are on its team's action list, which gives
  // each its status, owner and due day, and takes changes to them.
  const [items, setItems] = useState<ActionItemList>();
  const [error, setError] = useState<string>();
  const loadItems = useCallback(
    () =>
      api<ActionItemList>('GET', `/api/action-items?kind=standup&meeting=${state.id}&status=all`).then(
        setItems,
        () => undefined,
      ),
    [state.id],
  );
  // Again whenever the stand-up changes, which is how a change someone else made arrives.
  useEffect(() => {
    void loadItems();
  }, [loadItems, state]);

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
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
          <h2 id={`${id}-actions`} className="text-xl font-semibold">
            {t('blockers.actionsTitle')}
          </h2>
          <ActionListLink teamId={state.teamId} />
        </div>
        {state.actions.length === 0 ? (
          <p className="text-muted-foreground">{t('blockers.noActions')}</p>
        ) : (
          <ul aria-labelledby={`${id}-actions`} className="divide-y overflow-hidden rounded-lg border bg-card">
            {/* The stand-up says which of its items to show; the team's list has the rest of what is known of them. */}
            {state.actions.flatMap((shown) => {
              const item = items?.items.find((entry) => entry.id === shown.id);
              return item
                ? [
                    <ActionItemRow
                      key={item.id}
                      item={item}
                      owners={items!.owners}
                      canChange={!state.archived}
                      onChanged={loadItems}
                      onError={setError}
                    >
                      {!state.archived && (
                        <RemoveButton title={item.title} onRemove={() => send('DELETE', `actions/${item.id}`)} />
                      )}
                    </ActionItemRow>,
                  ]
                : [];
            })}
          </ul>
        )}
        <ErrorMessage>{error}</ErrorMessage>
      </div>
    </section>
  );
}
