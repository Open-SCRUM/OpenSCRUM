import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { api } from '../../api.ts';
import { ErrorMessage } from '../../ui.tsx';

/**
 * The summary of a day as plain text, to copy into a chat or a tracker.
 * `version` changes whenever the stand-up does, so the summary stays current.
 */
export function StandupSummary({
  id,
  day,
  version,
}: {
  id: string;
  day: string;
  version: string;
}) {
  const { t } = useTranslation('standups');
  const [text, setText] = useState<string>();
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api<{ text: string }>('GET', `/api/standups/${id}/summary?day=${day}`).then(
      (summary) => setText(summary.text),
      (failure: Error) => setError(failure.message),
    );
  }, [id, day, version]);

  if (error) return <ErrorMessage>{error}</ErrorMessage>;
  if (text === undefined) return null;

  return (
    <section aria-labelledby="summary-heading" className="max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h2 id="summary-heading" className="text-xl font-semibold">
          {t('summary.title')}
        </h2>
        <Button
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch {
              // Browsers only allow copying on HTTPS or localhost. On a plain
              // HTTP address, show the text so it can be copied by hand.
              prompt(t('summary.prompt'), text);
            }
          }}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? t('summary.copied') : t('summary.copy')}
        </Button>
      </div>
      <pre
        tabIndex={0}
        aria-label={t('summary.label')}
        className="overflow-x-auto rounded-lg border bg-card p-4 text-sm whitespace-pre-wrap wrap-anywhere"
      >
        {text}
      </pre>
    </section>
  );
}
