import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SummaryExport } from '../../components/SummaryExport.tsx';
import { api } from '../../api.ts';
import { ErrorMessage } from '../../ui.tsx';

/**
 * The summary of a day as plain text, to copy into a chat or a tracker,
 * download as a PDF or publish to Confluence. `version` changes whenever the stand-up does, so the summary stays current.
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
        <SummaryExport base={`/api/standups/${id}`} text={text} day={day} />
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
