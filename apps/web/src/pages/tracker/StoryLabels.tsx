import { MAX_STORY_LABELS, type StoryLabelChoices } from '@openscrum/shared';
import { X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { api, errorMessage } from '../../api.ts';
import { Button, ErrorMessage } from '../../ui.tsx';

/**
 * Changes an imported story's labels. Jira takes any label, so one can be
 * typed, with the site's labels suggested; a Linear story can only have its
 * team's, so they are picked from a list. The change stays here until the
 * story is sent to its tracker.
 */
export function StoryLabels({
  base,
  labels,
  onDone,
}: {
  /** The story's API address. */
  base: string;
  labels: string[];
  onDone: () => void;
}) {
  const { t } = useTranslation('planning');
  const [chosen, setChosen] = useState(labels);
  const [choices, setChoices] = useState<StoryLabelChoices>();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const listId = useId();

  useEffect(() => {
    api<StoryLabelChoices>('GET', `${base}/labels`).then(setChoices, (failure: Error) =>
      setError(failure.message),
    );
  }, [base]);

  const full = chosen.length >= MAX_STORY_LABELS;
  const available = (choices?.labels ?? []).filter((label) => !chosen.includes(label));
  const add = (label: string) => {
    const clean = label.trim();
    if (clean && !chosen.includes(clean) && !full) setChosen([...chosen, clean]);
  };

  return (
    <form
      className="space-y-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        const failure = await errorMessage(api('POST', `${base}/labels`, { labels: chosen }));
        setPending(false);
        setError(failure);
        if (!failure) onDone();
      }}
    >
      {chosen.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={t('tracker.labels.title')}>
          {chosen.map((label) => (
            <li key={label}>
              {/* The whole label is the button that takes it off, so it is easy to hit. */}
              <button
                type="button"
                className="inline-flex h-6 items-center gap-1 rounded-sm border border-hairline pr-1 pl-1.5 text-xs text-fg transition-colors duration-100 hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:h-10 pointer-coarse:px-2.5"
                aria-label={t('tracker.labels.remove', { label })}
                onClick={() => setChosen(chosen.filter((entry) => entry !== label))}
              >
                {label}
                <X aria-hidden className="size-3 text-fg-muted" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-fg-muted">{t('tracker.labels.none')}</p>
      )}

      {choices?.freeText ? (
        <div className="flex gap-2">
          <Input
            aria-label={t('tracker.labels.add')}
            placeholder={t('tracker.labels.typePlaceholder')}
            list={listId}
            maxLength={255}
            value={typed}
            disabled={full}
            className="min-w-0 flex-1 sm:max-w-64"
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              // Enter adds the label rather than saving them all.
              if (event.key !== 'Enter') return;
              event.preventDefault();
              add(typed);
              setTyped('');
            }}
          />
          <datalist id={listId}>
            {available.map((label) => (
              <option key={label} value={label} />
            ))}
          </datalist>
          <Button
            type="button"
            variant="outline"
            disabled={!typed.trim() || full}
            onClick={() => {
              add(typed);
              setTyped('');
            }}
          >
            {t('tracker.labels.addButton')}
          </Button>
        </div>
      ) : (
        choices && (
          <NativeSelect
            aria-label={t('tracker.labels.add')}
            className="w-full sm:w-64"
            value=""
            disabled={available.length === 0 || full}
            onChange={(event) => add(event.target.value)}
          >
            <option value="">
              {available.length === 0 ? t('tracker.labels.noMore') : t('tracker.labels.pick')}
            </option>
            {available.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </NativeSelect>
        )
      )}

      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={pending}>
          {t('tracker.labels.save')}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onDone}>
          {t('cancel', { ns: 'common' })}
        </Button>
      </div>
    </form>
  );
}
