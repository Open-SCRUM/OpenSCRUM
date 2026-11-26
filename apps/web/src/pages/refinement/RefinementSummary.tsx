import type { RefinementOutcome } from '@openscrum/shared';
import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { api } from '../../api.ts';
import { ErrorMessage } from '../../ui.tsx';
import { SummaryExport } from '../../components/SummaryExport.tsx';

/** What the server sends for a meeting's summary. */
type Summary = {
  rows: {
    title: string;
    key: string | null;
    url: string | null;
    outcome: RefinementOutcome | null;
    notes: string;
    criteria: { text: string; done: boolean }[];
    splitTitles: string[];
  }[];
  text: string;
};

/**
 * The record of a meeting: each story with its outcome, notes, acceptance
 * criteria and any stories it was split into, ready to copy as text, download
 * as CSV or PDF, or publish to Confluence. `version` changes whenever the meeting does, so the summary
 * stays current.
 */
export function RefinementSummary({ id, version }: { id: string; version: string }) {
  const { t } = useTranslation('refinement');
  const base = `/api/refinements/${id}`;
  const [summary, setSummary] = useState<Summary>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<Summary>('GET', `${base}/summary`).then(setSummary, (e: Error) => setError(e.message));
  }, [base, version]);

  if (error) return <ErrorMessage>{error}</ErrorMessage>;
  if (!summary) return null;

  return (
    <section aria-labelledby="summary-heading" className="max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h2 id="summary-heading" className="text-xl font-semibold">
          {t('summary.title')}
        </h2>
        <SummaryExport base={base} text={summary.text} csv={`${base}/summary.csv`} />
      </div>

      {summary.rows.length === 0 ? (
        <p className="text-muted-foreground">{t('noStories')}</p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-lg border bg-card">
          {summary.rows.map((row, index) => (
            <li key={index} className="flex items-start gap-3 p-3 sm:px-4">
              <div className="min-w-0 flex-1 space-y-2">
                <div className="space-y-1">
                  <p className="font-medium wrap-anywhere">{row.title}</p>
                  {row.key &&
                    (row.url ? (
                      <a
                        className="text-xs font-semibold text-brand-text underline underline-offset-2"
                        href={row.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {row.key}
                      </a>
                    ) : (
                      <span className="text-xs font-semibold text-muted-foreground">{row.key}</span>
                    ))}
                </div>
                {row.splitTitles.length > 0 && (
                  <div className="space-y-1 text-sm">
                    <p className="text-muted-foreground">{t('splitInto')}</p>
                    <ul className="list-disc space-y-0.5 pl-5">
                      {row.splitTitles.map((title) => (
                        <li key={title} className="wrap-anywhere">
                          {title}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {row.notes && <p className="text-sm whitespace-pre-wrap wrap-anywhere">{row.notes}</p>}
                {row.criteria.length > 0 && (
                  <ul className="space-y-0.5 text-sm" aria-label={t('criteria.title')}>
                    {row.criteria.map((criterion, at) => (
                      <li key={at} className="flex items-start gap-2">
                        <Check
                          aria-hidden
                          className={cn('mt-0.5 size-4 shrink-0', !criterion.done && 'invisible')}
                        />
                        <span className={cn('wrap-anywhere', criterion.done && 'text-muted-foreground')}>
                          {criterion.done && <span className="sr-only">{t('summary.done')}</span>}
                          {criterion.text}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {row.outcome ? (
                <Badge variant="secondary" className="mt-0.5 shrink-0">
                  {t(`outcome.${row.outcome}`)}
                </Badge>
              ) : (
                <span className="mt-0.5 shrink-0 text-sm text-muted-foreground">{t('notDecided')}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
