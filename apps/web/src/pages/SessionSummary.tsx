import { Check, Copy, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useFormat } from '../i18n';
import { api } from '../api.ts';
import { ErrorMessage } from '../ui.tsx';

/** What the server sends for a session's summary. */
type Summary = {
  name: string;
  rows: {
    title: string;
    key: string | null;
    url: string | null;
    estimate: string | null;
    rounds: number;
    lowest: string | null;
    highest: string | null;
  }[];
  total: number | null;
  unestimated: string[];
  text: string;
};

/** "3–8", or "5" when everyone chose the same card. */
const range = (lowest: string | null, highest: string | null) =>
  lowest === null || highest === null ? null : lowest === highest ? lowest : `${lowest}–${highest}`;

/**
 * The record of a session: each story with its estimate, the range of the
 * votes and the rounds it took, ready to copy as text or download as CSV.
 * `version` changes whenever the session does, so the summary stays current.
 */
export function SessionSummary({ sessionId, version }: { sessionId: string; version: string }) {
  const { t } = useTranslation('planning');
  const format = useFormat();
  const base = `/api/planning/sessions/${sessionId}`;
  const [summary, setSummary] = useState<Summary>();
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);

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
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(summary.text);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              } catch {
                // Browsers only allow copying on HTTPS or localhost. On a plain
                // HTTP address, show the text so it can be copied by hand.
                prompt(t('summary.copyPrompt', { ns: 'meeting' }), summary.text);
              }
            }}
          >
            {copied ? <Check /> : <Copy />}
            {copied ? t('summary.copied', { ns: 'meeting' }) : t('summary.copy', { ns: 'meeting' })}
          </Button>
          <Button asChild variant="outline">
            <a href={`${base}/summary.csv`} download>
              <Download />
              {t('summary.downloadCsv', { ns: 'meeting' })}
            </a>
          </Button>
        </div>
      </div>

      {summary.rows.length === 0 ? (
        <p className="text-muted-foreground">{t('summary.noStories')}</p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-lg border bg-card">
          {summary.rows.map((row, index) => {
            const votes = range(row.lowest, row.highest);
            return (
              <li key={index} className="flex items-start gap-3 p-3 sm:px-4">
                <div className="min-w-0 flex-1 space-y-1">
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
                  <p className="text-sm text-muted-foreground">
                    {[
                      votes && t('summary.votes', { range: votes }),
                      row.rounds > 0 && t('summary.rounds', { count: row.rounds }),
                    ]
                      .filter(Boolean)
                      .join(' · ') || t('summary.noVotes')}
                  </p>
                </div>
                {row.estimate ? (
                  <Badge variant="secondary" className="mt-0.5 shrink-0 tabular-nums">
                    {row.estimate}
                  </Badge>
                ) : (
                  <span className="mt-0.5 shrink-0 text-sm text-muted-foreground">{t('summary.noEstimate')}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="space-y-1 text-sm">
        {summary.total !== null && (
          <p className="font-medium">{t('summary.total', { total: format.number(summary.total, { maximumFractionDigits: 1 }) })}</p>
        )}
        {summary.unestimated.length > 0 && (
          <p className="text-muted-foreground wrap-anywhere">
            {t('summary.unestimated', { stories: summary.unestimated.join(', ') })}
          </p>
        )}
      </div>
    </section>
  );
}
