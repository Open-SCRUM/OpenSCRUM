import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HealthAreaResult } from '@openscrum/shared';
import { cn } from '@/lib/utils';
import { api } from '../../api.ts';
import { ErrorMessage } from '../../ui.tsx';
import { SummaryActions } from '../meeting/SummaryActions.tsx';
import { Spread, Verdict } from './HealthBits.tsx';
import { useHealthText } from './useHealthText.ts';

/** What the server sends for a health check's summary. It holds totals only. */
type Summary = {
  areas: {
    name: string;
    result: HealthAreaResult;
    previous: HealthAreaResult | null;
    notes: string;
  }[];
  actions: { title: string; area: string | null; owner: string | null; done: boolean }[];
  text: string;
};

/**
 * The record of a health check: each area's result, last time's result, notes
 * and the action items, ready to copy as text or download as Markdown.
 * `version` changes whenever the health check does, so the summary stays current.
 */
export function HealthCheckSummary({ id, version }: { id: string; version: string }) {
  const { t } = useTranslation('health-checks');
  const text = useHealthText();
  const base = `/api/health-checks/${id}`;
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
        <SummaryActions
          text={summary.text}
          csvPath={`${base}/summary.md`}
          downloadLabel={t('summary.download')}
        />
      </div>

      <ul className="divide-y overflow-hidden rounded-lg border bg-card">
        {summary.areas.map((area) => (
          <li key={area.name} className="space-y-2 p-3 sm:px-4">
            <div className="flex items-center justify-between gap-3">
              <p className="font-medium wrap-anywhere">{text.area(area).name}</p>
              <Verdict result={area.result} />
            </div>
            <Spread result={area.result} />
            {area.previous && (
              <p className="text-sm text-muted-foreground">
                {t('lastTime')} <Verdict result={area.previous} />
              </p>
            )}
            {area.notes && <p className="text-sm whitespace-pre-wrap wrap-anywhere">{area.notes}</p>}
          </li>
        ))}
      </ul>

      <div className="space-y-2">
        <h3 className="font-semibold">{t('summary.actions')}</h3>
        {summary.actions.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('none')}</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {summary.actions.map((action, index) => (
              <li key={index} className="flex items-start gap-2">
                <Check
                  aria-hidden
                  className={cn('mt-0.5 size-4 shrink-0', !action.done && 'invisible')}
                />
                <span className={cn('wrap-anywhere', action.done && 'text-muted-foreground')}>
                  <span className="sr-only">{action.done ? t('done') : t('notDone')} </span>
                  {action.area && <span className="font-medium">{text.area({ name: action.area }).name}: </span>}
                  {action.title}
                  {action.owner && <span className="text-muted-foreground"> ({action.owner})</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
