import type { ActionItem, MeetingActionsState } from '@openscrum/shared';
import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ActionItemRow } from './ActionItemRow.tsx';
import { SendControls } from './Sending.tsx';

/** The team's action list for a team, or the organisation-wide one. */
export const actionListPath = (teamId: string | null) => (teamId ? `/actions?team=${teamId}` : '/actions');

/** A link to the whole of a team's action list. */
export function ActionListLink({ teamId }: { teamId: string | null }) {
  const { t } = useTranslation('actions');
  return (
    <Link
      to={actionListPath(teamId)}
      className="inline-flex items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
    >
      {t('allOfTheTeams')}
      <ArrowRight aria-hidden className="size-3.5" />
    </Link>
  );
}

/**
 * The team's open action items from its other meetings, shown in a
 * retrospective or health check so that nothing drops out of sight: they stay
 * until they are done or dropped, however many meetings pass. They can be
 * ticked off, dropped, given an owner and a due day from here. Nothing shows
 * when there are none, and a guest never has any.
 */
export function TeamActions({
  state,
  canChange,
  onError,
  controls,
}: {
  state: MeetingActionsState;
  canChange: boolean;
  onError: (message: string | undefined) => void;
  /**
   * The meeting's own controls for an item, such as sending it to a tracker,
   * where the meeting can do that. Without them, an item that was sent shows
   * the issue it went to.
   */
  controls?: (item: ActionItem) => ReactNode;
}) {
  const { t } = useTranslation('actions');
  const { teamId } = state;
  if (state.teamActions.length === 0) return null;
  return (
    <section aria-labelledby="team-actions" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div>
          <h2 id="team-actions" className="font-semibold">
            {teamId ? t('teamOpen') : t('organisationOpen')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('teamOpenHint')}</p>
        </div>
        <ActionListLink teamId={teamId} />
      </div>
      <ul className="divide-y overflow-hidden rounded-lg border bg-card">
        {state.teamActions.map((item) => (
          <ActionItemRow
            key={`${item.kind}:${item.id}`}
            item={item}
            owners={state.actionOwners}
            canChange={canChange}
            showMeeting
            onError={onError}
          >
            {controls?.(item) ?? (item.sent && <SendControls item={item} sendTo={[]} onSend={() => {}} />)}
          </ActionItemRow>
        ))}
      </ul>
    </section>
  );
}
