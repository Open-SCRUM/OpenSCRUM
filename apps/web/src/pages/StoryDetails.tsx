import {
  MAX_DESCRIPTION_LENGTH,
  trackerNames,
  type PlanningState,
  type RefreshResult,
  type StoryDetails as Details,
  type StorySync,
} from '@openscrum/shared';
import type { TFunction } from 'i18next';
import { Ellipsis, FilePlus2, Pencil, RefreshCw, Send, Square, SquareCheck, Tags } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '../api.ts';
import { ErrorMessage } from '../ui.tsx';
import { createTargets, sendTarget, syncStatus } from './tracker/story-sync.ts';
import { StoryLabels } from './tracker/StoryLabels.tsx';
import { CreateInTracker, SendStory, SyncFooter, useTrackerList, type SendPreview } from './tracker/StoryTracker.tsx';

type Story = Pick<
  PlanningState['stories'][number],
  'id' | 'title' | 'source' | 'externalKey' | 'externalUrl'
>;

/** Refinement only: what else goes to the tracker with the story. */
type Extras = { criteria: { text: string; done: boolean }[]; notes: string };

/**
 * How a description's Markdown is drawn. Raw HTML in it is dropped, and
 * react-markdown already refuses links that are not web or email addresses.
 * Images are shown as links rather than loaded: those in tracker descriptions
 * need the tracker's sign-in, and loading them would tell the tracker (or
 * anyone else) who is looking.
 */
const markdownComponents = (t: TFunction): Components => ({
  // A link whose address was refused is left as its text.
  a: ({ node: _, href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
  img: ({ src, alt }) =>
    typeof src === 'string' ? (
      <a href={src} target="_blank" rel="noreferrer">
        {alt ? t('details.imageNamed', { alt }) : t('details.image')}
      </a>
    ) : null,
});

/**
 * Markdown, styled to sit quietly under a story's title. Element styles are
 * set here rather than with a typography plugin, to match the app's own.
 */
const markdownClass = cn(
  'space-y-3 text-sm leading-relaxed wrap-anywhere',
  '[&_a]:text-brand-text [&_a]:underline [&_a]:underline-offset-2',
  '[&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold',
  '[&_h3]:font-semibold [&_h4]:font-semibold [&_h5]:font-semibold [&_h6]:font-semibold',
  '[&_ul]:list-disc [&_ol]:list-decimal [&_:is(ul,ol)]:space-y-1 [&_:is(ul,ol)]:pl-5',
  '[&_li>ul]:mt-1 [&_li>ol]:mt-1 [&_.contains-task-list]:list-none [&_.contains-task-list]:pl-1',
  '[&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground',
  '[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[0.85em]',
  '[&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3',
  '[&_pre_code]:bg-transparent [&_pre_code]:p-0',
  '[&_table]:block [&_table]:overflow-x-auto [&_:is(th,td)]:border [&_:is(th,td)]:px-2 [&_:is(th,td)]:py-1 [&_th]:text-left',
  '[&_hr]:border-border',
);

/**
 * A description, shown in full on a wide screen (scrolling if it is long) and
 * cut down to a few lines on a phone, with Show more to open it. When
 * `collapsible`, it is cut down on every screen, so what follows it stays in
 * view, and opens to its full length.
 */
function Description({ markdown, collapsible = false }: { markdown: string; collapsible?: boolean }) {
  const { t } = useTranslation('planning');
  const components = useMemo(() => markdownComponents(t), [t]);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // Whether there is more than fits, so Show more only appears when it would do something.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const check = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [markdown]);

  return (
    <div>
      <div
        ref={box}
        className={cn(
          markdownClass,
          collapsible
            ? !expanded && 'max-h-28 overflow-hidden mask-b-from-60% sm:max-h-32'
            : cn(
                'sm:max-h-80 sm:overflow-y-auto',
                !expanded && 'max-sm:max-h-28 max-sm:overflow-hidden max-sm:mask-b-from-60%',
              ),
        )}
      >
        <Markdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
          {markdown}
        </Markdown>
      </div>
      {(overflows || expanded) && (
        <Button
          variant="link"
          size="sm"
          className={cn('h-auto px-0', !collapsible && 'sm:hidden')}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t('details.showLess') : t('details.showMore')}
        </Button>
      )}
    </div>
  );
}

/** Says what a refresh found, in a sentence. */
function describeRefresh({ updated, missing, failed }: RefreshResult, t: TFunction) {
  const parts = [t('details.refreshUpdated', { count: updated })];
  if (missing.length > 0) {
    parts.push(t('details.refreshMissing', { count: missing.length, keys: missing.join(', ') }));
  }
  for (const failure of failed) parts.push(failure.message);
  return parts.join(' ');
}

/**
 * Asks the server to refresh stories from their trackers and returns what to
 * tell the person who asked. The updated stories arrive over the WebSocket.
 */
export async function refreshStories(path: string, t: TFunction) {
  try {
    return describeRefresh(await api<RefreshResult>('POST', path), t);
  } catch (failure) {
    return (failure as Error).message;
  }
}

/**
 * Everything known about the story being discussed, under its title: where it
 * came from, its type, status, assignee and labels, and its description. Its
 * description, and an imported story's labels, can be changed here. With
 * `sync`, it also says what has not been sent to the story's tracker, and its
 * "…" menu sends it there, or creates a typed-in story in one.
 */
export function StoryDetails({
  sessionId,
  basePath,
  story,
  details,
  readOnly,
  collapsible = false,
  sync,
  onSync,
  extras,
  onEditTitle,
}: {
  /** The planning poker session the story is in; without one, `basePath` is where the story is. */
  sessionId?: string;
  basePath?: string;
  story: Story;
  details: Details;
  readOnly: boolean;
  /** Cuts a long description down to a few lines on every screen, with Show more. */
  collapsible?: boolean;
  /** Where the story stands with its tracker (see `useStorySync`); without it, nothing is said about sending. */
  sync?: StorySync;
  /** Takes what a send or create answered with. */
  onSync?: (sync: StorySync) => void;
  /** Refinement: the acceptance criteria and notes, which are sent with the story. */
  extras?: Extras;
  /** Offers Edit title in the story's menu, for a page that edits the title where it shows it. */
  onEditTitle?: () => void;
}) {
  const { t } = useTranslation('planning');
  const trackerList = useTrackerList();
  const [editing, setEditing] = useState<'description' | 'labels'>();
  const [dialog, setDialog] = useState<'send' | 'create'>();
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  // A send's error the person has refreshed the story for. The server keeps
  // it until the next send, but it is no longer news.
  const [dismissed, setDismissed] = useState<string>();
  const base = basePath ?? `/api/planning/sessions/${sessionId}/stories/${story.id}`;
  const imported = Boolean(story.externalKey);

  const facts = [details.issueType, details.status, details.assignee].filter(Boolean);
  const tracked = sync && !readOnly ? sync : undefined;
  const sendTo = tracked ? sendTarget(tracked) : null;
  const createIn = tracked ? createTargets(tracked) : [];
  const status = tracked ? syncStatus(tracked, dismissed) : undefined;
  const hasMenu = !readOnly;

  const refresh = async () => {
    setRefreshing(true);
    const before = sync?.error ?? undefined;
    try {
      const result = await api<RefreshResult>('POST', `${base}/refresh`);
      setMessage(describeRefresh(result, t));
      if (result.failed.length === 0 && result.missing.length === 0) setDismissed(before);
    } catch (failure) {
      setMessage((failure as Error).message);
    }
    setRefreshing(false);
  };

  // What the send preview shows for each field that would change.
  const preview: SendPreview = {
    title: { content: <p className="wrap-anywhere">{story.title}</p> },
    description: {
      content: details.description ? (
        <div className="rounded-md border border-hairline p-3">
          <Description markdown={details.description} />
        </div>
      ) : (
        <p className="text-fg-muted">{t('tracker.preview.noDescription')}</p>
      ),
    },
    labels: {
      content:
        details.labels.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {details.labels.map((label) => (
              <Badge key={label} variant="outline" className="font-normal">
                {label}
              </Badge>
            ))}
          </div>
        ) : (
          <p className="text-fg-muted">{t('tracker.preview.noLabels')}</p>
        ),
      note: t('tracker.preview.labelsNote'),
    },
    criteria: {
      content: (
        <ul className="space-y-1">
          {extras?.criteria.map((criterion, index) => (
            <li key={index} className="flex items-start gap-2">
              {criterion.done ? (
                <SquareCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-secondary" />
              ) : (
                <Square aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
              )}
              <span className="sr-only">{criterion.done ? t('tracker.preview.done') : t('tracker.preview.notDone')}</span>
              <span className="wrap-anywhere">{criterion.text}</span>
            </li>
          ))}
        </ul>
      ),
      note: t('tracker.preview.criteriaNote'),
    },
    notes: {
      content: <p className="whitespace-pre-wrap wrap-anywhere">{extras?.notes}</p>,
      note: t('tracker.preview.notesNote'),
    },
  };

  // The story's "…" menu: its edits, and sending it to its tracker or creating it in one.
  const menu = hasMenu && (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-fg-muted"
          aria-label={t('tracker.menu', { title: story.title })}
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max">
        {onEditTitle && (
          <DropdownMenuItem onSelect={onEditTitle}>
            <Pencil />
            {t('session.editTitle')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => setEditing('description')}>
          <Pencil />
          {details.description ? t('details.edit') : t('details.add')}
        </DropdownMenuItem>
        {imported && (
          <DropdownMenuItem onSelect={() => setEditing('labels')}>
            <Tags />
            {t('tracker.editLabels')}
          </DropdownMenuItem>
        )}
        {(sendTo || createIn.length > 0) && <DropdownMenuSeparator />}
        {sendTo && tracked && (
          <DropdownMenuItem
            disabled={tracked.unsent.length === 0 || tracked.busy}
            onSelect={() => setDialog('send')}
          >
            <Send />
            {tracked.unsent.length === 0
              ? t('tracker.nothingToSend', { tracker: trackerNames[sendTo] })
              : t('tracker.sendTo', { tracker: trackerNames[sendTo] })}
          </DropdownMenuItem>
        )}
        {createIn.length > 0 && tracked && (
          <DropdownMenuItem disabled={tracked.busy} onSelect={() => setDialog('create')}>
            <FilePlus2 />
            {t('tracker.createIn', { tracker: trackerList(createIn.map((target) => target.provider)) })}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  // A typed-in story has no facts to show, so its menu goes on the row under its description.
  const factsRow = imported || facts.length > 0 || details.labels.length > 0;

  return (
    <div className="mt-3 space-y-3">
      {factsRow && (
        <div className="flex items-start gap-2">
          <div className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-fg-muted">
            {story.externalKey &&
              (story.externalUrl ? (
                <a
                  className="font-semibold text-brand-text underline underline-offset-2"
                  href={story.externalUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {story.externalKey}
                </a>
              ) : (
                <span className="font-semibold">{story.externalKey}</span>
              ))}
            {facts.map((fact) => (
              <span key={fact}>{fact}</span>
            ))}
            {editing !== 'labels' &&
              details.labels.map((label) => (
                <Badge key={label} variant="outline" className="font-normal">
                  {label}
                </Badge>
              ))}
            {imported && !readOnly && (
              <Button
                variant="ghost"
                size="sm"
                className="-ml-1 h-7 text-muted-foreground"
                disabled={refreshing}
                onClick={refresh}
              >
                <RefreshCw className={cn(refreshing && 'animate-spin')} />
                {t('details.refresh')}
              </Button>
            )}
          </div>
          {menu}
        </div>
      )}

      {message && (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}

      {editing === 'labels' && (
        <StoryLabels base={base} labels={details.labels} onDone={() => setEditing(undefined)} />
      )}

      {editing === 'description' ? (
        <form
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const description = String(new FormData(event.currentTarget).get('description') ?? '');
            const failure = await errorMessage(api('POST', `${base}/description`, { description }));
            setError(failure);
            if (!failure) setEditing(undefined);
          }}
        >
          <Textarea
            name="description"
            aria-label={t('details.description')}
            defaultValue={details.description ?? ''}
            maxLength={MAX_DESCRIPTION_LENGTH}
            placeholder={t('details.placeholder')}
            className="max-h-80"
            autoFocus
          />
          <ErrorMessage>{error}</ErrorMessage>
          <div className="flex gap-2">
            <Button type="submit" size="sm">
              {t('details.save')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(undefined)}>
              {t('cancel', { ns: 'common' })}
            </Button>
          </div>
        </form>
      ) : (
        <>
          {details.description && <Description markdown={details.description} collapsible={collapsible} />}
          {!factsRow && menu && (
            <div className="flex items-center gap-2">
              {/* A typed-in story with nothing written yet invites a description; otherwise it is in the menu. */}
              {!details.description && editing === undefined && (
                <Button variant="ghost" size="sm" className="-ml-2" onClick={() => setEditing('description')}>
                  <Pencil />
                  {t('details.add')}
                </Button>
              )}
              <div className="ml-auto">{menu}</div>
            </div>
          )}
        </>
      )}

      {tracked && status && (
        <SyncFooter
          sync={tracked}
          status={status}
          onReview={sendTo && !tracked.busy ? () => setDialog('send') : undefined}
          onRefresh={imported ? refresh : undefined}
          refreshing={refreshing}
        />
      )}

      {dialog === 'send' && tracked && (
        <SendStory
          base={base}
          sync={tracked}
          preview={preview}
          onClose={() => setDialog(undefined)}
          onSynced={(after) => onSync?.(after)}
          onRefresh={refresh}
        />
      )}
      {dialog === 'create' && tracked && (
        <CreateInTracker
          path={`${base}/create-issue`}
          targets={createIn}
          title={(name) => t('tracker.createTitle', { tracker: name })}
          description={extras ? t('tracker.createDescriptionRefinement') : t('tracker.createDescription')}
          submitLabel={t('tracker.createSubmit')}
          onClose={() => setDialog(undefined)}
          onSynced={(after) => {
            onSync?.(after);
            return after.error ?? undefined;
          }}
        />
      )}
    </div>
  );
}

