import { Check, ChevronDown, Copy, Download, ExternalLink, FileText, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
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

/** Whether a summary can be published to Confluence, where it went before, and where its team last published. */
type ConfluenceState = {
  state: 'ready' | 'reconnect' | 'unavailable';
  page: { url: string } | null;
  target: { spaceId: string; parentId: string | null } | null;
};

/**
 * The ways to take a meeting's summary away, the same on every summary page:
 * copy it as text, and in a menu download it as Markdown or CSV (where the
 * meeting has them), as a PDF, and publish it to Confluence (where the
 * organisation's Jira connection can). What a meeting does not have is left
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
  const [copied, setCopied] = useState(false);
  const [confluence, setConfluence] = useState<ConfluenceState>();
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string>();
  const query = day ? `?${new URLSearchParams({ day })}` : '';

  // Off to Atlassian, to agree to the access Confluence needs; it comes back to Settings.
  const reconnect = async () => {
    try {
      const { url } = await api<{ url: string }>('POST', '/api/trackers/jira/oauth', { write: true });
      window.location.assign(url);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  // Asked once for each summary (and day), not each time the meeting changes:
  // it asks Atlassian, and a live meeting changes with every vote.
  useEffect(() => {
    // Without Confluence the menu simply does not offer it.
    api<ConfluenceState>('GET', `${base}/confluence${query}`).then(setConfluence, () => setConfluence(undefined));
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
          {confluence?.state === 'ready' && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setPublishing(true)}>
                <Upload />
                {confluence.page ? t('summary.confluence.again') : t('summary.confluence.publish')}
              </DropdownMenuItem>
            </>
          )}
          {/*
            Only an owner or admin is told: they are the ones who can connect
            Jira again. It is the same as connecting again with write access
            in Settings, which a connection made with write access before
            Confluence was asked for has no button for.
          */}
          {confluence?.state === 'reconnect' && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={reconnect} className="flex-col items-start gap-0.5">
                <span className="flex items-center gap-2">
                  <Upload />
                  {t('summary.confluence.reconnect')}
                </span>
                <span className="text-xs whitespace-normal text-muted-foreground">
                  {t('summary.confluence.reconnectNote')}
                </span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {error && <ErrorMessage>{error}</ErrorMessage>}
      {publishing && confluence && (
        <PublishDialog
          path={`${base}/confluence${query}`}
          state={confluence}
          onPublished={(url) => setConfluence({ ...confluence, page: { url } })}
          onClose={() => setPublishing(false)}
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
function PublishDialog({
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
        // Where the team published last, unless it can no longer be published to.
        setSpaceId((current) => (found.some((space) => space.id === current) ? current : (found[0]?.id ?? '')));
      },
      (failure: Error) => setError(failure.message),
    );
  }, [choosing]);

  useEffect(() => {
    // Once the spaces are known, so that a remembered space that is gone is never asked for.
    if (!choosing || !spaceId || !spaces) return;
    // A slower answer for the space chosen before must not replace this one's.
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
