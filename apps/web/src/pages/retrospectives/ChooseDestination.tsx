import type { RetroSendTarget } from '@openscrum/shared';
import { useTranslation } from 'react-i18next';
import { api, errorMessage } from '../../api.ts';
import { ChooseDestination as ChooseTrackerDestination } from '../tracker/ChooseDestination.tsx';

/**
 * Where action items go in a tracker: a Linear team, or a Jira project and the
 * type of issue to create. It is chosen once for the whole organisation, the
 * first time someone sends an action item, and can be changed from here later.
 */
export function ChooseDestination({
  target,
  base,
  onClose,
  onChosen,
}: {
  target: RetroSendTarget;
  /** The retrospective's API address; the choice is saved through it. */
  base: string;
  onClose: () => void;
  /** Called once the choice is saved. */
  onChosen: () => void;
}) {
  const { t } = useTranslation('retrospectives');
  return (
    <ChooseTrackerDestination
      targets={[target]}
      title={(tracker) => t('destination.title', { tracker })}
      description={t('destination.description')}
      submitLabel={t('save')}
      onClose={onClose}
      onSubmit={async ({ provider, ...destination }) => {
        const failure = await errorMessage(api('POST', `${base}/send-destination`, { provider, destination }));
        if (!failure) onChosen();
        return failure;
      }}
    />
  );
}
