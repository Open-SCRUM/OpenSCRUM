import { trackerNames, type ActionItem, type RetroSendTarget, type TrackerProvider } from '@openscrum/shared';
import { ExternalLink, Settings2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui.tsx';

// Sending a meeting's action items to Jira, Linear or GitHub, the same from a
// retrospective as from a health check. Only shown for trackers connected with
// the access to create issues (`sendTo`), and never to a guest.

/** Where an item went in a tracker, or the buttons that send it there. A dropped item is not sent. */
export function SendControls({
  item,
  sendTo,
  onSend,
}: {
  item: ActionItem;
  sendTo: RetroSendTarget[];
  onSend: (provider: TrackerProvider) => void;
}) {
  const { t } = useTranslation('actions');
  if (item.sent) {
    return (
      <a
        href={item.sent.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex shrink-0 items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
        aria-label={t('opensIn', { key: item.sent.key, tracker: trackerNames[item.sent.provider] })}
      >
        {item.sent.key}
        <ExternalLink className="size-3.5" aria-hidden />
      </a>
    );
  }
  if (item.status === 'dropped') return null;
  return sendTo.map(({ provider }) => (
    <Button
      key={provider}
      variant="outline"
      size="sm"
      className="shrink-0"
      aria-label={t('sendLabel', { title: item.title, tracker: trackerNames[provider] })}
      onClick={() => onSend(provider)}
    >
      {t('send', { tracker: trackerNames[provider] })}
    </Button>
  ));
}

/** Takes an item out of the meeting altogether. */
export function RemoveButton({ title, onRemove }: { title: string; onRemove: () => void }) {
  const { t } = useTranslation('actions');
  return (
    <Button variant="ghost" size="icon-sm" aria-label={t('remove', { title })} onClick={onRemove}>
      <X />
    </Button>
  );
}

/**
 * For each tracker: send every open item of the meeting that has not been sent
 * yet, and change where they go once that has been chosen.
 */
export function SendAll({
  sendTo,
  items,
  onSendAll,
  onChangeDestination,
}: {
  sendTo: RetroSendTarget[];
  items: ActionItem[];
  onSendAll: (provider: TrackerProvider) => void;
  onChangeDestination: (provider: TrackerProvider) => void;
}) {
  const { t } = useTranslation('actions');
  /** Where action items go in a tracker, as people name it: "Project, Issue type". */
  const destinationName = (destination: NonNullable<RetroSendTarget['destination']>) =>
    destination.issueTypeName
      ? t('destination', { project: destination.projectName, issueType: destination.issueTypeName })
      : destination.projectName;
  if (sendTo.length === 0 || items.length === 0) return null;
  const unsent = items.some((item) => item.status === 'open' && !item.sent);
  return (
    <div className="flex flex-wrap gap-2">
      {sendTo.map((target) => (
        <div key={target.provider} className="flex items-center gap-1">
          {unsent && (
            <Button variant="outline" size="sm" onClick={() => onSendAll(target.provider)}>
              {t('sendAll', { tracker: trackerNames[target.provider] })}
            </Button>
          )}
          {target.destination && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('changeDestination', {
                tracker: trackerNames[target.provider],
                destination: destinationName(target.destination),
              })}
              title={t('sentTo', { destination: destinationName(target.destination) })}
              onClick={() => onChangeDestination(target.provider)}
            >
              <Settings2 />
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
