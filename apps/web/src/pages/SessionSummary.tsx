import type { ConfidenceVoteSummaryData } from '@openscrum/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { SummaryExport } from '../components/SummaryExport.tsx';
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
  confidenceVote?: ConfidenceVoteSummaryData | null;
  text: string;
};

/** "3–8", or "5" when everyone chose the same card. */
const range = (lowest: string | null, highest: string | null) =>
  lowest === null || highest === null ? null : lowest === highest ? lowest : `${lowest}–${highest}`;

/**
 * The record of a session: each story with its estimate, the range of the
 * votes and the rounds it took, ready to copy as text, download as CSV or
 * PDF, or publish to Confluence.
 * `version` changes whenever the session does, so the summary stays current.
 */
export function SessionSummary({ sessionId, version }: { sessionId: string; version: string }) {
  const { t } = useTranslation('planning');
  const { t: tc } = useTranslation('confidence');
  const format = useFormat();
  const base = `/api/planning/sessions/${sessionId}`;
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
        <SummaryExport base={base} text={summary.text} markdown={`${base}/summary.md`} csv={`${base}/summary.csv`} />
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

      {summary.confidenceVote && (
        <div className="space-y-2 rounded-lg border bg-card p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{tc('summary.confidenceHeading')}</h3>
            {summary.confidenceVote.revealed && summary.confidenceVote.stats?.average !== null ? (
              <Badge variant="secondary" className="figures">
                {tc('results.average', {
                  average: format.number(summary.confidenceVote.stats!.average!, { maximumFractionDigits: 1 }),
                })}
              </Badge>
            ) : (
              <Badge variant="outline">{tc('summary.notRevealed')}</Badge>
            )}
          </div>
          {summary.confidenceVote.revealed && summary.confidenceVote.stats && (
            <p className="text-muted-foreground">
              {tc('results.votesCount', { count: summary.confidenceVote.stats.count })}
              {summary.confidenceVote.concerns.length > 0
                ? ` · ${tc('results.concernsTitle', { count: summary.confidenceVote.concerns.length })}`
                : ` · ${tc('results.noConcerns')}`}
            </p>
          )}
          {summary.confidenceVote.risks.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              {summary.confidenceVote.risks.map((risk, index) => (
                <li key={index} className="wrap-anywhere">
                  {risk.text} ({risk.authorName})
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
