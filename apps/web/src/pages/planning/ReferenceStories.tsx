import {
  cardNumber,
  isNumeric,
  MAX_REFERENCE_CARD_LENGTH,
  MAX_REFERENCE_NOTES_LENGTH,
  MAX_REFERENCE_TITLE_LENGTH,
  MAX_REFERENCES_PER_CARD,
  type ReferenceStoriesInfo,
  type ReferenceStory,
} from '@openscrum/shared';
import { BookMarked, ChevronDown, Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '../../api.ts';
import { Button, ConfirmButton, ErrorMessage, Section } from '../../ui.tsx';

/** Groups reference stories by card value, ordered by deck position / numeric value. */
function groupByCard(stories: readonly ReferenceStory[], cards: readonly string[] = []) {
  const groups = new Map<string, ReferenceStory[]>();
  for (const story of stories) {
    const bucket = groups.get(story.cardValue) ?? [];
    bucket.push(story);
    groups.set(story.cardValue, bucket);
  }
  const numeric = cards.length > 0 ? isNumeric(cards) : [...groups.keys()].every((value) => cardNumber(value) !== null);
  const rank = (value: string) => {
    const index = cards.indexOf(value);
    if (index !== -1) return index;
    const num = numeric ? cardNumber(value) : null;
    if (num !== null) return cards.length + num;
    return Number.MAX_SAFE_INTEGER;
  };
  return [...groups.entries()].sort(
    ([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true }),
  );
}

/**
 * Collapsible reference stories panel shown inside Planning Poker (live and
 * async, including for guests). Collapsed by default so the voting stage stays
 * uncluttered on desktop and mobile.
 */
export function ReferenceStoriesPanel({
  cards,
  info,
  className,
}: {
  cards: readonly string[];
  info: ReferenceStoriesInfo | undefined;
  className?: string;
}) {
  const { t } = useTranslation('planning');
  const [open, setOpen] = useState(false);
  const panelId = useId();

  if (!info || info.stories.length === 0) return null;
  const grouped = groupByCard(info.stories, cards);

  return (
    <div className={cn('rounded-lg border border-hairline bg-card/60', className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm font-medium text-fg-secondary transition-colors hover:text-fg focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex items-center gap-2">
          <BookMarked aria-hidden className="size-4 text-fg-muted" />
          <span>{t('references.title')}</span>
          <Badge variant="secondary" className="figures">
            {info.stories.length}
          </Badge>
        </span>
        <ChevronDown
          aria-hidden
          className={cn('size-4 text-fg-muted transition-transform duration-150', open && 'rotate-180')}
        />
      </button>
      {open && (
        <div id={panelId} className="space-y-3 border-t border-hairline px-3 py-3 text-sm">
          {info.inherited && <p className="text-xs text-fg-muted">{t('references.inherited')}</p>}
          <ul className="space-y-3">
            {grouped.map(([cardValue, entries]) => (
              <li key={cardValue} className="space-y-1.5">
                <div className="flex items-start gap-2.5">
                  <Badge variant="outline" className="figures mt-0.5 shrink-0 font-semibold">
                    {cardValue}
                  </Badge>
                  <ul className="min-w-0 flex-1 space-y-2">
                    {entries.map((story) => (
                      <li key={story.id} className="space-y-0.5">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <span className="font-medium text-fg wrap-anywhere">{story.title}</span>
                          {story.issueKey &&
                            (story.issueUrl ? (
                              <a
                                href={story.issueUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-xs font-semibold text-brand-text underline underline-offset-2"
                              >
                                {story.issueKey}
                              </a>
                            ) : (
                              <span className="text-xs font-semibold text-fg-muted">{story.issueKey}</span>
                            ))}
                        </div>
                        {story.notes && <p className="text-xs text-fg-muted wrap-anywhere">{story.notes}</p>}
                      </li>
                    ))}
                  </ul>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Dialog to pin an already-estimated planning poker story as a team/org reference story. */
export function PinReferenceDialog({
  open,
  onOpenChange,
  sessionId,
  story,
  onPinned,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  story: { id: string; title: string; estimate: string } | null;
  onPinned: (cardValue: string) => void;
}) {
  const { t } = useTranslation('planning');
  const notesId = useId();
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (open) {
      setNotes('');
      setError(undefined);
    }
  }, [open, story?.id]);

  if (!story) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            setSaving(true);
            const failure = await errorMessage(
              api(
                'POST',
                `/api/planning/sessions/${sessionId}/stories/${story.id}/pin-reference`,
                { notes },
              ),
            );
            setSaving(false);
            setError(failure);
            if (!failure) {
              onOpenChange(false);
              onPinned(story.estimate);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('references.pinTitle')}</DialogTitle>
            <DialogDescription>
              {t('references.pinDescription', { title: story.title, card: story.estimate })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={notesId}>{t('references.notesLabel')}</Label>
            <Textarea
              id={notesId}
              rows={3}
              maxLength={MAX_REFERENCE_NOTES_LENGTH}
              placeholder={t('references.notesPlaceholder')}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </div>
          <ErrorMessage>{error}</ErrorMessage>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('cancel', { ns: 'common' })}
            </Button>
            <Button type="submit" loading={saving}>
              {t('references.pinSubmit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Form fields for adding or editing a reference story in Settings or Team Settings. */
function ReferenceStoryForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: Partial<Pick<ReferenceStory, 'cardValue' | 'title' | 'notes' | 'issueKey' | 'issueUrl'>>;
  submitLabel: string;
  onSubmit: (values: {
    cardValue: string;
    title: string;
    notes: string;
    issueKey: string | null;
    issueUrl: string | null;
  }) => Promise<string | undefined>;
  onCancel?: () => void;
}) {
  const { t } = useTranslation('planning');
  const idPrefix = useId();
  const [cardValue, setCardValue] = useState(initial?.cardValue ?? '');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [issueKey, setIssueKey] = useState(initial?.issueKey ?? '');
  const [issueUrl, setIssueUrl] = useState(initial?.issueUrl ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  return (
    <form
      className="max-w-xl space-y-3 rounded-lg border bg-card p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setSaving(true);
        const failure = await onSubmit({
          cardValue: cardValue.trim(),
          title: title.trim(),
          notes: notes.trim(),
          issueKey: issueKey.trim() || null,
          issueUrl: issueUrl.trim() || null,
        });
        setSaving(false);
        setError(failure);
        if (!failure && !initial) {
          setCardValue('');
          setTitle('');
          setNotes('');
          setIssueKey('');
          setIssueUrl('');
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)]">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-card`}>{t('references.cardLabel')}</Label>
          <Input
            id={`${idPrefix}-card`}
            required
            maxLength={MAX_REFERENCE_CARD_LENGTH}
            placeholder={t('references.cardPlaceholder')}
            value={cardValue}
            onChange={(event) => setCardValue(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-title`}>{t('references.titleLabel')}</Label>
          <Input
            id={`${idPrefix}-title`}
            required
            maxLength={MAX_REFERENCE_TITLE_LENGTH}
            placeholder={t('references.titlePlaceholder')}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-notes`}>{t('references.notesLabel')}</Label>
        <Textarea
          id={`${idPrefix}-notes`}
          rows={2}
          maxLength={MAX_REFERENCE_NOTES_LENGTH}
          placeholder={t('references.notesPlaceholder')}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-key`}>{t('references.issueKeyLabel')}</Label>
          <Input
            id={`${idPrefix}-key`}
            maxLength={64}
            placeholder={t('references.issueKeyPlaceholder')}
            value={issueKey}
            onChange={(event) => setIssueKey(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-url`}>{t('references.issueUrlLabel')}</Label>
          <Input
            id={`${idPrefix}-url`}
            type="url"
            maxLength={2000}
            placeholder={t('references.issueUrlPlaceholder')}
            value={issueUrl}
            onChange={(event) => setIssueUrl(event.target.value)}
          />
        </div>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={saving}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            {t('cancel', { ns: 'common' })}
          </Button>
        )}
      </div>
    </form>
  );
}

/** Full CRUD manager for organisation-wide or team-specific reference stories. */
export function ReferenceStoriesManager({ teamId }: { teamId: string | null }) {
  const { t } = useTranslation('planning');
  const [stories, setStories] = useState<ReferenceStory[]>();
  const [editingId, setEditingId] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(() => {
    const query = teamId ? `?team=${encodeURIComponent(teamId)}` : '';
    api<ReferenceStoriesInfo>('GET', `/api/reference-stories${query}`).then(
      (result) => {
        setStories(result.stories);
        setError(undefined);
      },
      (failure: Error) => setError(failure.message),
    );
  }, [teamId]);

  useEffect(() => {
    load();
  }, [load]);

  const grouped = stories ? groupByCard(stories) : [];

  return (
    <Section
      title={t('references.title')}
      description={
        teamId
          ? t('references.descriptionTeam', { max: MAX_REFERENCES_PER_CARD })
          : t('references.descriptionOrg')
      }
    >
      <div className="space-y-4">
        <ErrorMessage>{error}</ErrorMessage>
        {stories && stories.length === 0 && !adding && (
          <p className="text-sm text-muted-foreground">{t('references.empty')}</p>
        )}
        {grouped.length > 0 && (
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {grouped.flatMap(([, entries]) =>
              entries.map((story) => (
                <li key={story.id} className="p-3 sm:px-4">
                  {editingId === story.id ? (
                    <ReferenceStoryForm
                      initial={story}
                      submitLabel={t('references.save')}
                      onCancel={() => setEditingId(undefined)}
                      onSubmit={async (values) => {
                        const failure = await errorMessage(
                          api('PUT', `/api/reference-stories/${story.id}`, values),
                        );
                        if (!failure) {
                          setEditingId(undefined);
                          load();
                        }
                        return failure;
                      }}
                    />
                  ) : (
                    <div className="flex items-start gap-3">
                      <Badge variant="outline" className="figures mt-0.5 shrink-0 font-semibold">
                        {story.cardValue}
                      </Badge>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <p className="text-sm font-medium wrap-anywhere">{story.title}</p>
                          {story.issueKey &&
                            (story.issueUrl ? (
                              <a
                                href={story.issueUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-xs font-semibold text-brand-text underline underline-offset-2"
                              >
                                {story.issueKey}
                              </a>
                            ) : (
                              <span className="text-xs font-semibold text-fg-muted">{story.issueKey}</span>
                            ))}
                        </div>
                        {story.notes && (
                          <p className="text-sm text-muted-foreground wrap-anywhere">{story.notes}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('references.edit', { title: story.title })}
                          onClick={() => setEditingId(story.id)}
                        >
                          <Pencil />
                        </Button>
                        <ConfirmButton
                          tone="destructive"
                          size="icon-sm"
                          aria-label={t('references.remove', { title: story.title })}
                          title={t('references.removeTitle', { title: story.title })}
                          description={t('references.removeDescription')}
                          confirmLabel={t('references.removeConfirm')}
                          onConfirm={async () => {
                            const failure = await errorMessage(
                              api('DELETE', `/api/reference-stories/${story.id}`),
                            );
                            if (failure) setError(failure);
                            else load();
                          }}
                        >
                          <Trash2 />
                        </ConfirmButton>
                      </div>
                    </div>
                  )}
                </li>
              )),
            )}
          </ul>
        )}

        {adding ? (
          <ReferenceStoryForm
            submitLabel={t('references.add')}
            onCancel={() => setAdding(false)}
            onSubmit={async (values) => {
              const failure = await errorMessage(
                api('POST', '/api/reference-stories', { ...values, teamId }),
              );
              if (!failure) {
                setAdding(false);
                load();
              }
              return failure;
            }}
          />
        ) : (
          <Button type="button" variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus />
            {t('references.add')}
          </Button>
        )}
      </div>
    </Section>
  );
}
