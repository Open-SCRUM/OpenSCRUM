import {
  healthVerdict,
  type HealthHistory as History,
  type HealthRating,
} from '@openscrum/shared';
import { ArrowLeft } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';
import { useFormat } from '../../i18n/index.ts';
import { api } from '../../api.ts';
import { ErrorMessage, PageHeader } from '../../ui.tsx';
import { teamLabel, useTeams } from '../teams/useTeams.ts';
import { useHealthText } from './useHealthText.ts';

const dotStyle: Record<HealthRating, string> = {
  green: 'bg-green-600 dark:bg-green-500',
  amber: 'bg-amber-500',
  red: 'bg-red-600 dark:bg-red-500',
};

/**
 * Each area over a team's past health checks: a grid of coloured dots, oldest
 * on the left. The grid is for looking at; a list of sentences says the same
 * for screen readers, who skip the grid.
 */
export function HealthHistory() {
  const { t } = useTranslation('health-checks');
  const text = useHealthText();
  const format = useFormat();
  const { teams } = useTeams();
  // An empty string is the health checks of the whole organisation.
  const [team, setTeam] = useState('');
  const [history, setHistory] = useState<History>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    setHistory(undefined);
    setError(undefined);
    api<History>('GET', `/api/health-checks/history${team ? `?team=${team}` : ''}`).then(
      setHistory,
      (failure: Error) => setError(failure.message),
    );
  }, [team]);

  /** A sentence for each area that says what the grid shows in colour. */
  const historyText =
    history?.areas.map((area) => {
      const steps = history.checks.flatMap((_, index) => {
        const result = area.results[index];
        const verdict = result ? healthVerdict(result.ratings) : null;
        return verdict ? [text.rating(verdict)] : [];
      });
      const name = text.area(area).name;
      return steps.length === 0
        ? t('history.noVotes', { area: name })
        : t('history.line', { area: name, steps: steps.join(t('history.then')) });
    }) ?? [];

  return (
    <>
      <Button asChild variant="ghost" size="sm" className="-ml-2 text-muted-foreground">
        <Link to="/health-checks">
          <ArrowLeft />
          {t('history.back')}
        </Link>
      </Button>
      <PageHeader
        title={t('history.title')}
        description={t('history.description')}
      />
      <div className="space-y-6">
        {teams.length > 0 && (
          <div className="max-w-xs space-y-2">
            <Label htmlFor="history-team">{t('history.team')}</Label>
            <NativeSelect
              id="history-team"
              className="w-full"
              value={team}
              onChange={(event) => setTeam(event.target.value)}
            >
              <NativeSelectOption value="">{t('history.wholeOrganisation')}</NativeSelectOption>
              {teams.map((entry) => (
                <NativeSelectOption key={entry.id} value={entry.id}>
                  {teamLabel(entry)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        )}
        <ErrorMessage>{error}</ErrorMessage>

        {history && history.checks.length === 0 && (
          <p className="rounded-lg border border-dashed px-4 py-10 text-center text-muted-foreground">
            {t(team ? 'history.emptyTeam' : 'history.emptyOrganisation')}
          </p>
        )}

        {history && history.checks.length > 0 && (
          <>
            <ul className="sr-only" aria-label={t('history.listLabel')}>
              {historyText.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <div aria-hidden className="overflow-x-auto rounded-lg border bg-card">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="px-3 py-2 font-medium">{t('history.area')}</th>
                    {history.checks.map((check) => (
                      <th key={check.id} className="px-2 py-2 text-center font-normal" title={check.name}>
                        <span className="block max-w-24 truncate">{check.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {format.date(check.createdAt, { dateStyle: 'short' })}
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {history.areas.map((area) => (
                    <tr key={area.name}>
                      <th scope="row" className="px-3 py-2 text-left font-normal">
                        {text.area(area).name}
                      </th>
                      {area.results.map((result, index) => {
                        const verdict = result ? healthVerdict(result.ratings) : null;
                        return (
                          <td key={index} className="px-2 py-2 text-center">
                            {verdict && result ? (
                              <span
                                title={t('history.dotTitle', { rating: text.rating(verdict), line: text.resultLine(result) })}
                                className={cn('inline-block size-4 rounded-full', dotStyle[verdict])}
                              />
                            ) : (
                              <span className="text-muted-foreground">–</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p aria-hidden className="text-xs text-muted-foreground">
              {t('history.hint')}
            </p>
          </>
        )}
      </div>
    </>
  );
}
