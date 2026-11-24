import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api.ts';
import { ErrorMessage } from '../../ui.tsx';
import { SummaryActions } from '../meeting/SummaryActions.tsx';

/**
 * The record of a retrospective, ready to copy as text or download as
 * Markdown. `version` changes whenever the retrospective does, so the summary
 * stays current. It never says who wrote a card.
 */
export function RetrospectiveSummary({ id, version }: { id: string; version: string }) {
  const { t } = useTranslation('retrospectives');
  const base = `/api/retrospectives/${id}`;
  const [text, setText] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<{ text: string }>('GET', `${base}/summary`).then(
      (summary) => setText(summary.text),
      (failure: Error) => setError(failure.message),
    );
  }, [base, version]);

  if (error) return <ErrorMessage>{error}</ErrorMessage>;
  if (text === undefined) return null;

  return (
    <section aria-labelledby="summary-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h2 id="summary-heading" className="font-semibold">
          {t('summary.title')}
        </h2>
        <SummaryActions
          text={text}
          csvPath={`${base}/summary.md`}
          downloadLabel={t('summary.download')}
        />
      </div>
      <pre className="max-h-96 overflow-auto rounded-lg border bg-muted/40 p-4 font-sans text-sm whitespace-pre-wrap wrap-anywhere">
        {text}
      </pre>
    </section>
  );
}
