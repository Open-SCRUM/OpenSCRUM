import {
  SUMMARY_PUBLISHERS,
  type LinearDocumentProject,
  type LinearDocumentSummaryState,
  type MeetingPublishersState,
  type NotionSummaryState,
  type NotionTarget,
  type NotionTargetKind,
  type SummaryPublisher,
} from '@openscrum/shared';
import { Check, ChevronDown, Copy, Download, ExternalLink, FileText, Upload } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { api } from '../api.ts';
import { Button, ErrorMessage } from '../ui.tsx';

type ConfluenceState = MeetingPublishersState['confluence'];

/**
 * The ways to take a meeting's summary away, the same on every summary page:
 * copy it as text, and in a menu download it as Markdown or CSV (where the
 * meeting has them), as a PDF, and publish it to Confluence, Notion or Linear
 * Documents (where the organisation can). What a meeting does not have is left
 * out. `base` is the meeting's address in the API; `day` picks a stand-up's day.
 */
export function SummaryExport({
  base,
  text,
  markdown,
  csv,
  day,
}: {
  base: string;
  text: string;
  /** Where the Markdown file is, if the meeting has one. */
  markdown?: string;
  /** Where the CSV file is, if the meeting has one. */
  csv?: string;
  day?: string;
}) {
  const { t } = useTranslation('meeting');
  const navigate = useNavigate();
  const [copied, setCopied] = useState(false);
  const [publishers, setPublishers] = useState<MeetingPublishersState>();
  const [activeDialog, setActiveDialog] = useState<SummaryPublisher | null>(null);
  const [error, setError] = useState<string>();
  const query = day ? `?${new URLSearchParams({ day })}` : '';

  const reconnectTracker = async (provider: 'jira' | 'linear') => {
    try {
      const { url } = await api<{ url: string }>('POST', `/api/trackers/${provider}/oauth`, { write: true });
      window.location.assign(url);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  // Asked once for each summary (and day), not each time the meeting changes.
  useEffect(() => {
    api<MeetingPublishersState>('GET', `${base}/publishers${query}`).then(
      setPublishers,
      () => setPublishers(undefined),
    );
  }, [base, query]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Browsers only allow copying on HTTPS or localhost. On a plain
      // HTTP address, show the text so it can be copied by hand.
      prompt(t('summary.copyPrompt'), text);
    }
  };

  // Order available publishers with the team's preferred publisher first.
  const orderedPublishers: SummaryPublisher[] = publishers?.preferred
    ? [publishers.preferred, ...SUMMARY_PUBLISHERS.filter((provider) => provider !== publishers.preferred)]
    : [...SUMMARY_PUBLISHERS];

  const visiblePublishers = publishers
    ? orderedPublishers.filter((provider) => publishers[provider].state !== 'unavailable')
    : [];

  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={copy}>
        {copied ? <Check /> : <Copy />}
        {copied ? t('summary.copied') : t('summary.copy')}
      </Button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">
            <Download />
            {t('summary.export')}
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max max-w-80">
          {markdown && (
            <DropdownMenuItem asChild>
              <a href={markdown} download>
                <FileText />
                {t('summary.downloadMarkdown')}
              </a>
            </DropdownMenuItem>
          )}
          {csv && (
            <DropdownMenuItem asChild>
              <a href={csv} download>
                <FileText />
                {t('summary.downloadCsv')}
              </a>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem asChild>
            <a href={`${base}/summary.pdf${query}`} download>
              <FileText />
              {t('summary.downloadPdf')}
            </a>
          </DropdownMenuItem>
          {visiblePublishers.length > 0 && <DropdownMenuSeparator />}
          {publishers &&
            visiblePublishers.map((provider) => {
              if (provider === 'confluence') {
                if (publishers.confluence.state === 'ready') {
                  return (
                    <DropdownMenuItem key="confluence" onSelect={() => setActiveDialog('confluence')}>
                      <Upload />
                      {publishers.confluence.page ? t('summary.confluence.again') : t('summary.confluence.publish')}
                    </DropdownMenuItem>
                  );
                }
                return (
                  <DropdownMenuItem
                    key="confluence"
                    onSelect={() => reconnectTracker('jira')}
                    className="flex-col items-start gap-0.5"
                  >
                    <span className="flex items-center gap-2">
                      <Upload />
                      {t('summary.confluence.reconnect')}
                    </span>
                    <span className="text-xs whitespace-normal text-muted-foreground">
                      {t('summary.confluence.reconnectNote')}
                    </span>
                  </DropdownMenuItem>
                );
              }
              if (provider === 'notion') {
                if (publishers.notion.state === 'ready') {
                  return (
                    <DropdownMenuItem key="notion" onSelect={() => setActiveDialog('notion')}>
                      <Upload />
                      {publishers.notion.page ? t('summary.notion.again') : t('summary.notion.publish')}
                    </DropdownMenuItem>
                  );
                }
                return (
                  <DropdownMenuItem
                    key="notion"
                    onSelect={() => navigate('/settings#publishing')}
                    className="flex-col items-start gap-0.5"
                  >
                    <span className="flex items-center gap-2">
                      <Upload />
                      {t('summary.notion.reconnect')}
                    </span>
                    <span className="text-xs whitespace-normal text-muted-foreground">
                      {t('summary.notion.reconnectNote')}
                    </span>
                  </DropdownMenuItem>
                );
              }
              if (publishers.linear.state === 'ready') {
                return (
                  <DropdownMenuItem key="linear" onSelect={() => setActiveDialog('linear')}>
                    <Upload />
                    {publishers.linear.document ? t('summary.linear.again') : t('summary.linear.publish')}
                  </DropdownMenuItem>
                );
              }
              return (
                <DropdownMenuItem
                  key="linear"
                  onSelect={() => reconnectTracker('linear')}
                  className="flex-col items-start gap-0.5"
                >
                  <span className="flex items-center gap-2">
                    <Upload />
                    {t('summary.linear.reconnect')}
                  </span>
                  <span className="text-xs whitespace-normal text-muted-foreground">
                    {t('summary.linear.reconnectNote')}
                  </span>
                </DropdownMenuItem>
              );
            })}
        </DropdownMenuContent>
      </DropdownMenu>
      {error && <ErrorMessage>{error}</ErrorMessage>}
      {activeDialog === 'confluence' && publishers && (
        <ConfluencePublishDialog
          path={`${base}/confluence${query}`}
          state={publishers.confluence}
          onPublished={(url) =>
            setPublishers({
              ...publishers,
              preferred: 'confluence',
              confluence: { ...publishers.confluence, page: { url } },
            })
          }
          onClose={() => setActiveDialog(null)}
        />
      )}
      {activeDialog === 'notion' && publishers && (
        <NotionPublishDialog
          path={`${base}/notion${query}`}
          state={publishers.notion}
          onPublished={(url, target) =>
            setPublishers({
              ...publishers,
              preferred: 'notion',
              notion: { ...publishers.notion, page: { url }, target: target ?? publishers.notion.target },
            })
          }
          onClose={() => setActiveDialog(null)}
        />
      )}
      {activeDialog === 'linear' && publishers && (
        <LinearPublishDialog
          path={`${base}/linear-document${query}`}
          state={publishers.linear}
          onPublished={(url, target) =>
            setPublishers({
              ...publishers,
              preferred: 'linear',
              linear: { ...publishers.linear, document: { url }, target: target ?? publishers.linear.target },
            })
          }
          onClose={() => setActiveDialog(null)}
        />
      )}
    </div>
  );
}

type Space = { id: string; key: string; name: string };
type Page = { id: string; title: string };

/**
 * Publishes the summary to Confluence. The first time, it asks for a space
 * and, if wanted, a page to go under, starting at where the team published
 * last; after that it updates the page it made.
 */
function ConfluencePublishDialog({
  path,
  state,
  onPublished,
  onClose,
}: {
  path: string;
  state: ConfluenceState;
  onPublished: (url: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('meeting');
  const choosing = !state.page;
  const [spaces, setSpaces] = useState<Space[]>();
  const [spaceId, setSpaceId] = useState(state.target?.spaceId ?? '');
  const [pages, setPages] = useState<Page[]>();
  const [parentId, setParentId] = useState(state.target?.parentId ?? '');
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<string>();

  useEffect(() => {
    if (!choosing) return;
    api<Space[]>('GET', '/api/confluence/spaces').then(
      (found) => {
        setSpaces(found);
        setSpaceId((current) => (found.some((space) => space.id === current) ? current : (found[0]?.id ?? '')));
      },
      (failure: Error) => setError(failure.message),
    );
  }, [choosing]);

  useEffect(() => {
    if (!choosing || !spaceId || !spaces) return;
    let current = true;
    setPages(undefined);
    setError(undefined);
    api<Page[]>('GET', `/api/confluence/spaces/${encodeURIComponent(spaceId)}/pages`).then(
      (found) => {
        if (!current) return;
        setPages(found);
        setParentId((chosen) => (found.some((page) => page.id === chosen) ? chosen : ''));
      },
      (failure: Error) => current && setError(failure.message),
    );
    return () => {
      current = false;
    };
  }, [choosing, spaceId, spaces]);

  const publish = async () => {
    setPending(true);
    setError(undefined);
    try {
      const result = await api<{ url: string }>('POST', path, choosing ? { spaceId, parentId: parentId || null } : {});
      setDone(result.url);
      onPublished(result.url);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setPending(false);
  };

  const url = done ?? state.page?.url;
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('summary.confluence.title')}</DialogTitle>
          <DialogDescription>
            {done ? t('summary.confluence.done') : choosing ? t('summary.confluence.choose') : t('summary.confluence.update')}
          </DialogDescription>
        </DialogHeader>
        {choosing && !done && (
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="confluence-space">{t('summary.confluence.space')}</Label>
              <NativeSelect
                id="confluence-space"
                className="w-full"
                value={spaceId}
                disabled={pending || !spaces}
                onChange={(event) => setSpaceId(event.target.value)}
              >
                {!spaces && <option value="">{t('summary.confluence.loading')}</option>}
                {spaces?.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.name}
                  </option>
                ))}
              </NativeSelect>
              {spaces?.length === 0 && (
                <p className="text-sm text-muted-foreground">{t('summary.confluence.noSpaces')}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="confluence-parent">{t('summary.confluence.parent')}</Label>
              <NativeSelect
                id="confluence-parent"
                className="w-full"
                value={parentId}
                disabled={pending || !pages}
                onChange={(event) => setParentId(event.target.value)}
              >
                <option value="">{t('summary.confluence.top')}</option>
                {pages?.map((page) => (
                  <option key={page.id} value={page.id}>
                    {page.title}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </div>
        )}
        {error && <ErrorMessage>{error}</ErrorMessage>}
        <DialogFooter>
          {url && (
            <Button asChild variant="outline">
              <a href={url} target="_blank" rel="noreferrer">
                <ExternalLink />
                {t('summary.confluence.open')}
              </a>
            </Button>
          )}
          {done ? (
            <Button onClick={onClose}>{t('close', { ns: 'common' })}</Button>
          ) : (
            <Button onClick={publish} disabled={pending || (choosing && !spaceId)}>
              <Upload />
              {pending
                ? t('summary.confluence.publishing')
                : choosing
                  ? t('summary.confluence.submit')
                  : t('summary.confluence.submitAgain')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const encodeNotionTarget = (kind: NotionTargetKind, id: string) => `${kind}:${id}`;

function decodeNotionTarget(value: string): { targetType: NotionTargetKind; targetId: string } | null {
  const separator = value.indexOf(':');
  if (separator <= 0) return null;
  const targetType = value.slice(0, separator) as NotionTargetKind;
  const targetId = value.slice(separator + 1);
  return targetId ? { targetType, targetId } : null;
}

/**
 * Publishes the summary to Notion under a chosen parent page or database
 * (data source), remembering the team's last location; re-publishing updates
 * the existing page in place.
 */
function NotionPublishDialog({
  path,
  state,
  onPublished,
  onClose,
}: {
  path: string;
  state: NotionSummaryState;
  onPublished: (url: string, target?: { targetType: NotionTargetKind; targetId: string }) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('meeting');
  const selectId = useId();
  const choosing = !state.page;
  const [targets, setTargets] = useState<NotionTarget[]>();
  const [selected, setSelected] = useState(
    state.target ? encodeNotionTarget(state.target.targetType, state.target.targetId) : '',
  );
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<string>();

  useEffect(() => {
    if (!choosing) return;
    api<NotionTarget[]>('GET', '/api/publishers/notion/targets').then(
      (found) => {
        setTargets(found);
        setSelected((current) => {
          if (found.some((item) => encodeNotionTarget(item.kind, item.id) === current)) return current;
          const first = found[0];
          return first ? encodeNotionTarget(first.kind, first.id) : '';
        });
      },
      (failure: Error) => setError(failure.message),
    );
  }, [choosing]);

  const publish = async () => {
    const decoded = choosing ? decodeNotionTarget(selected) : null;
    if (choosing && !decoded) return;
    setPending(true);
    setError(undefined);
    try {
      const result = await api<{ url: string }>('POST', path, decoded ?? {});
      setDone(result.url);
      onPublished(result.url, decoded ?? undefined);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setPending(false);
  };

  const databases = targets?.filter((item) => item.kind !== 'page') ?? [];
  const pages = targets?.filter((item) => item.kind === 'page') ?? [];
  const url = done ?? state.page?.url;

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('summary.notion.title')}</DialogTitle>
          <DialogDescription>
            {done ? t('summary.notion.done') : choosing ? t('summary.notion.choose') : t('summary.notion.update')}
          </DialogDescription>
        </DialogHeader>
        {choosing && !done && (
          <div className="space-y-2">
            <Label htmlFor={selectId}>{t('summary.notion.parent')}</Label>
            <NativeSelect
              id={selectId}
              className="w-full"
              value={selected}
              disabled={pending || !targets}
              onChange={(event) => setSelected(event.target.value)}
            >
              {!targets && <option value="">{t('summary.notion.loading')}</option>}
              {databases.length > 0 && (
                <optgroup label={t('summary.notion.databases')}>
                  {databases.map((item) => (
                    <option key={encodeNotionTarget(item.kind, item.id)} value={encodeNotionTarget(item.kind, item.id)}>
                      {item.title}
                    </option>
                  ))}
                </optgroup>
              )}
              {pages.length > 0 && (
                <optgroup label={t('summary.notion.pages')}>
                  {pages.map((item) => (
                    <option key={encodeNotionTarget(item.kind, item.id)} value={encodeNotionTarget(item.kind, item.id)}>
                      {item.title}
                    </option>
                  ))}
                </optgroup>
              )}
            </NativeSelect>
            {targets?.length === 0 && (
              <p className="text-sm text-muted-foreground">{t('summary.notion.noTargets')}</p>
            )}
          </div>
        )}
        {error && <ErrorMessage>{error}</ErrorMessage>}
        <DialogFooter>
          {url && (
            <Button asChild variant="outline">
              <a href={url} target="_blank" rel="noreferrer">
                <ExternalLink />
                {t('summary.notion.open')}
              </a>
            </Button>
          )}
          {done ? (
            <Button onClick={onClose}>{t('close', { ns: 'common' })}</Button>
          ) : (
            <Button onClick={publish} disabled={pending || (choosing && !selected)}>
              <Upload />
              {pending
                ? t('summary.notion.publishing')
                : choosing
                  ? t('summary.notion.submit')
                  : t('summary.notion.submitAgain')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Publishes the summary as a Linear Document in a chosen project (or at the
 * workspace level), remembering the team's last location; re-publishing
 * updates the existing document in place.
 */
function LinearPublishDialog({
  path,
  state,
  onPublished,
  onClose,
}: {
  path: string;
  state: LinearDocumentSummaryState;
  onPublished: (url: string, target?: { targetType: 'project' | 'workspace'; targetId: string | null }) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('meeting');
  const selectId = useId();
  const choosing = !state.document;
  const [projects, setProjects] = useState<LinearDocumentProject[]>();
  const [projectId, setProjectId] = useState(
    state.target?.targetType === 'project' ? (state.target.targetId ?? '') : '',
  );
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<string>();

  useEffect(() => {
    if (!choosing) return;
    api<LinearDocumentProject[]>('GET', '/api/publishers/linear/projects').then(
      (found) => {
        setProjects(found);
        setProjectId((current) => (current && found.some((project) => project.id === current) ? current : ''));
      },
      (failure: Error) => setError(failure.message),
    );
  }, [choosing]);

  const publish = async () => {
    setPending(true);
    setError(undefined);
    const target = projectId
      ? ({ targetType: 'project', targetId: projectId } as const)
      : ({ targetType: 'workspace', targetId: null } as const);
    try {
      const result = await api<{ url: string }>('POST', path, choosing ? target : {});
      setDone(result.url);
      onPublished(result.url, choosing ? target : undefined);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setPending(false);
  };

  const url = done ?? state.document?.url;
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('summary.linear.title')}</DialogTitle>
          <DialogDescription>
            {done ? t('summary.linear.done') : choosing ? t('summary.linear.choose') : t('summary.linear.update')}
          </DialogDescription>
        </DialogHeader>
        {choosing && !done && (
          <div className="space-y-2">
            <Label htmlFor={selectId}>{t('summary.linear.project')}</Label>
            <NativeSelect
              id={selectId}
              className="w-full"
              value={projectId}
              disabled={pending || !projects}
              onChange={(event) => setProjectId(event.target.value)}
            >
              {!projects && <option value="">{t('summary.linear.loading')}</option>}
              {projects && <option value="">{t('summary.linear.workspace')}</option>}
              {projects?.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
        {error && <ErrorMessage>{error}</ErrorMessage>}
        <DialogFooter>
          {url && (
            <Button asChild variant="outline">
              <a href={url} target="_blank" rel="noreferrer">
                <ExternalLink />
                {t('summary.linear.open')}
              </a>
            </Button>
          )}
          {done ? (
            <Button onClick={onClose}>{t('close', { ns: 'common' })}</Button>
          ) : (
            <Button onClick={publish} disabled={pending || (choosing && !projects)}>
              <Upload />
              {pending
                ? t('summary.linear.publishing')
                : choosing
                  ? t('summary.linear.submit')
                  : t('summary.linear.submitAgain')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
