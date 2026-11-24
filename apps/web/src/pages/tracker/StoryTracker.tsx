import {
  STORY_SYNC_FIELDS,
  trackerNames,
  type RetroSendTarget,
  type StorySync,
  type StorySyncField,
  type TrackerProvider,
} from '@openscrum/shared';
import { Check, CircleAlert, LoaderCircle, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { api } from '../../api.ts';
import { useFormat } from '../../i18n/format.ts';
import { Button, ErrorMessage } from '../../ui.tsx';
import { ChooseDestination } from './ChooseDestination.tsx';
import { type SyncStatus } from './story-sync.ts';

/** "title and labels", in the language being shown. */
function useFieldList() {
  const { t, i18n } = useTranslation('planning');
  return (fields: StorySyncField[]) =>
    new Intl.ListFormat(i18n.resolvedLanguage, { style: 'long', type: 'conjunction' }).format(
      fields.map((field) => t(`tracker.field.${field}`)),
    );
}

/** "Jira or Linear", for an action that can go to either. */
export function useTrackerList() {
  const { i18n } = useTranslation();
  return (providers: TrackerProvider[]) =>
    new Intl.ListFormat(i18n.resolvedLanguage, { style: 'long', type: 'disjunction' }).format(
      providers.map((provider) => trackerNames[provider]),
    );
}

/**
 * The quiet line at the foot of a story about its tracker: what has not been
 * sent, that it is being sent, when it last was, or why it could not be.
 */
export function SyncFooter({
  sync,
  status,
  onReview,
  onRefresh,
  refreshing,
}: {
  sync: StorySync;
  status: SyncStatus;
  /** Opens the send preview; absent when the viewer cannot send. */
  onReview?: () => void;
  /** Refreshes an imported story from its tracker; absent when the viewer cannot. */
  onRefresh?: () => void;
  refreshing: boolean;
}) {
  const { t } = useTranslation('planning');
  const format = useFormat();
  const fieldList = useFieldList();
  if (status.kind === 'none') return null;
  const tracker = sync.source ? trackerNames[sync.source] : '';

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-hairline pt-3 text-sm">
      {status.kind === 'busy' && (
        <p role="status" className="flex items-center gap-2 text-fg-muted">
          <LoaderCircle aria-hidden className="size-4 animate-spin" />
          {sync.source ? t('tracker.sending', { tracker }) : t('tracker.creating')}
        </p>
      )}
      {status.kind === 'error' && (
        <>
          <p role="alert" className="flex min-w-0 items-start gap-2 text-danger-text">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="wrap-anywhere">{status.message}</span>
          </p>
          {sync.source && onRefresh && (
            <Button variant="ghost" size="sm" className="-ml-2" disabled={refreshing} onClick={onRefresh}>
              <RefreshCw className={cn(refreshing && 'animate-spin')} />
              {t('tracker.refreshFrom', { tracker })}
            </Button>
          )}
        </>
      )}
      {status.kind === 'unsent' && (
        <>
          <p className="flex min-w-0 items-center gap-2 text-fg-secondary">
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
            <span>{t('tracker.notSent', { tracker, fields: fieldList(sync.unsent) })}</span>
          </p>
          {onReview && (
            <Button variant="ghost" size="sm" className="-ml-2" onClick={onReview}>
              {t('tracker.review')}
            </Button>
          )}
        </>
      )}
      {status.kind === 'sent' && (
        <p className="flex items-center gap-2 text-fg-muted">
          <Check aria-hidden className="size-4 text-success-text" />
          <span>
            {t('tracker.sent', { tracker, when: format.relativeTime(status.at) })}
          </span>
        </p>
      )}
    </div>
  );
}

/** One part of what a send would change, as the preview shows it. */
export type SendPreview = Partial<Record<StorySyncField, { content: ReactNode; note?: string }>>;

/**
 * Shows what sending an imported story would change on its issue, field by
 * field, and sends it on request. When the tracker refuses (the issue changed
 * there, say), it says why and offers to refresh the story instead.
 */
export function SendStory({
  base,
  sync,
  preview,
  onClose,
  onSynced,
  onRefresh,
}: {
  base: string;
  sync: StorySync;
  preview: SendPreview;
  onClose: () => void;
  onSynced: (sync: StorySync) => void;
  /** Refreshes the story from its tracker. */
  onRefresh: () => Promise<void>;
}) {
  const { t } = useTranslation('planning');
  const [pending, setPending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [failure, setFailure] = useState<string>();
  const tracker = trackerNames[sync.source!];
  const fields = STORY_SYNC_FIELDS.filter((field) => sync.unsent.includes(field));
  const busy = pending || refreshing;

  const send = async () => {
    setPending(true);
    try {
      const after = await api<StorySync>('POST', `${base}/send`);
      onSynced(after);
      // Sent, or someone else is sending it, which the story then shows.
      if (!after.error) return onClose();
      setFailure(after.error);
    } catch (error) {
      setFailure((error as Error).message);
    }
    setPending(false);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('tracker.sendTitle', { tracker })}</DialogTitle>
          <DialogDescription>
            {t('tracker.sendDescription', { tracker, key: sync.externalKey ?? '' })}
          </DialogDescription>
        </DialogHeader>
        <dl className="max-h-[50svh] space-y-4 overflow-y-auto">
          {fields.map((field) => (
            <div key={field} className="space-y-1.5">
              <dt className="text-sm font-medium">{t(`tracker.heading.${field}`)}</dt>
              <dd className="space-y-1.5 text-sm">
                {preview[field]?.content}
                {preview[field]?.note && <p className="text-fg-muted">{preview[field]!.note}</p>}
              </dd>
            </div>
          ))}
        </dl>
        <ErrorMessage>{failure}</ErrorMessage>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {failure ? t('tracker.close') : t('cancel', { ns: 'common' })}
          </Button>
          {failure ? (
            <Button
              loading={refreshing}
              onClick={async () => {
                setRefreshing(true);
                await onRefresh();
                onClose();
              }}
            >
              <RefreshCw />
              {t('tracker.refreshFrom', { tracker })}
            </Button>
          ) : (
            <Button loading={pending} disabled={fields.length === 0} onClick={send}>
              {t('tracker.send')}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Creates a typed-in story, or a Split's new stories, in a tracker, asking
 * where: the project and issue type, or the team, starting at the meeting's
 * team's default. Resolves the dialog with the server's answer.
 */
export function CreateInTracker({
  path,
  targets,
  title,
  description,
  submitLabel,
  onClose,
  onSynced,
}: {
  /** Where to post the choice: the story's create-issue or split-issues address. */
  path: string;
  targets: RetroSendTarget[];
  title: (tracker: string) => string;
  description: ReactNode;
  submitLabel: string;
  onClose: () => void;
  /**
   * Takes the server's answer. Resolves with what went wrong, to keep the
   * dialog open with it, or with nothing to close it.
   */
  onSynced: (sync: StorySync) => string | undefined;
}) {
  return (
    <ChooseDestination
      targets={targets}
      title={title}
      description={description}
      submitLabel={submitLabel}
      onClose={onClose}
      onSubmit={async ({ provider, projectId, issueTypeId }) => {
        try {
          const failure = onSynced(await api<StorySync>('POST', path, { provider, projectId, issueTypeId }));
          if (!failure) onClose();
          return failure;
        } catch (error) {
          return (error as Error).message;
        }
      }}
    />
  );
}
