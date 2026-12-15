import {
  DEFAULT_INSIGHTS_WINDOW,
  healthVerdict,
  INSIGHTS_WINDOWS,
  parseInsightsWindow,
  type ActionItemsWeeklyBucket,
  type CapacityVelocityPoint,
  type EstimationDisagreementItem,
  type EstimationWeeklyBucket,
  type HealthRating,
  type InsightsWindowDays,
  type TeamInsights,
} from '@openscrum/shared';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';
import { api } from '../api.ts';
import { useFormat } from '../i18n/index.ts';
import { ErrorMessage, PageHeader, PageTitle, Section, Sections } from '../ui.tsx';
import { useHealthText } from './health-checks/useHealthText.ts';
import { teamLabel, useTeams } from './teams/useTeams.ts';

const healthDotStyle: Record<HealthRating, string> = {
  green: 'bg-green-600 dark:bg-green-500',
  amber: 'bg-amber-500',
  red: 'bg-red-600 dark:bg-red-500',
};

/** Small KPI tile displaying a single team-level metric. */
function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border bg-card px-4 py-3">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums text-fg">{value}</dd>
    </div>
  );
}

/** Stacked weekly bar chart for estimation alignment (agreed on first reveal vs. split votes). */
function EstimationChart({
  weekly,
  agreedTotal,
  splitTotal,
  storiesTotal,
}: {
  weekly: EstimationWeeklyBucket[];
  agreedTotal: number;
  splitTotal: number;
  storiesTotal: number;
}) {
  const { t } = useTranslation('insights');
  const format = useFormat();
  const width = 100;
  const height = 44;
  const top = Math.max(...weekly.map((entry) => entry.stories), 1);
  const slot = width / Math.max(weekly.length, 1);

  return (
    <figure className="space-y-3 rounded-lg border bg-card p-4">
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-fg">{t('estimation.chart.title')}</span>
        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-xs bg-emerald-600 dark:bg-emerald-500" />
            {t('estimation.chart.agreedLegend')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-xs bg-amber-500" />
            {t('estimation.chart.splitLegend')}
          </span>
        </div>
      </figcaption>
      <svg
        role="img"
        aria-label={t('estimation.chart.summary', {
          weeks: weekly.length,
          agreed: agreedTotal,
          split: splitTotal,
          total: storiesTotal,
        })}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="h-24 w-full"
      >
        <line
          x1="0"
          x2={width}
          y1={height - 0.5}
          y2={height - 0.5}
          className="stroke-border"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
        {weekly.map((bucket, index) => {
          const usableHeight = height - 3;
          const agreedHeight = (bucket.agreedFirstReveal / top) * usableHeight;
          const splitHeight = (bucket.split / top) * usableHeight;
          const barX = index * slot + slot * 0.16;
          const barWidth = slot * 0.68;
          return (
            <g key={bucket.weekStart}>
              {bucket.agreedFirstReveal > 0 && (
                <rect
                  x={barX}
                  y={height - 1 - agreedHeight}
                  width={barWidth}
                  height={agreedHeight}
                  className="fill-emerald-600 dark:fill-emerald-500"
                />
              )}
              {bucket.split > 0 && (
                <rect
                  x={barX}
                  y={height - 1 - agreedHeight - splitHeight}
                  width={barWidth}
                  height={splitHeight}
                  className="fill-amber-500"
                />
              )}
            </g>
          );
        })}
      </svg>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">{t('common.showTable')}</summary>
        <div
          tabIndex={0}
          role="region"
          aria-label={t('estimation.chart.tableCaption')}
          className="mt-2 overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <table className="w-full text-sm">
            <caption className="sr-only">{t('estimation.chart.tableCaption')}</caption>
            <thead>
              <tr className="border-b text-left">
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {t('estimation.chart.week')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {t('estimation.chart.stories')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {t('estimation.chart.agreed')}
                </th>
                <th scope="col" className="py-1.5 pl-2 text-right font-medium">
                  {t('estimation.chart.split')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {weekly.map((bucket) => (
                <tr key={bucket.weekStart}>
                  <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                    {format.date(bucket.weekStart)}
                  </th>
                  <td className="px-2 py-1.5 text-right tabular-nums">{format.number(bucket.stories)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {format.number(bucket.agreedFirstReveal)}
                  </td>
                  <td className="py-1.5 pl-2 text-right tabular-nums">{format.number(bucket.split)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

/** Ranked semantic table showing labels or story types with the highest estimation disagreement. */
function DisagreementTable({
  title,
  hint,
  emptyMessage,
  items,
}: {
  title: string;
  hint?: string;
  emptyMessage: string;
  items: EstimationDisagreementItem[];
}) {
  const { t } = useTranslation('insights');
  const format = useFormat();

  return (
    <div className="space-y-2 rounded-lg border bg-card p-4">
      <div>
        <h3 className="font-medium text-fg">{title}</h3>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {items.length === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">{emptyMessage}</p>
      ) : (
        <div
          tabIndex={0}
          className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {t('estimation.disagreement.name')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {t('estimation.disagreement.stories')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {t('estimation.disagreement.split')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {t('estimation.disagreement.splitRate')}
                </th>
                <th scope="col" className="py-1.5 pl-2 text-right font-medium">
                  {t('estimation.disagreement.avgRevotes')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.map((item) => (
                <tr key={item.name}>
                  <th scope="row" className="py-2 pr-3 text-left font-normal">
                    <div className="space-y-1">
                      <span>{item.name}</span>
                      <div aria-hidden className="h-1.5 w-full max-w-36 overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-amber-500"
                          style={{ width: `${Math.min(100, item.splitRate)}%` }}
                        />
                      </div>
                    </div>
                  </th>
                  <td className="px-2 py-2 text-right tabular-nums">{format.number(item.stories)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{format.number(item.split)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">
                    {t('common.percent', { value: format.number(item.splitRate) })}
                  </td>
                  <td className="py-2 pl-2 text-right tabular-nums">{format.number(item.avgRevotes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Grouped weekly bar chart for opened, completed and dropped action items. */
function ActionItemsChart({
  weekly,
  openedTotal,
  completedTotal,
  droppedTotal,
}: {
  weekly: ActionItemsWeeklyBucket[];
  openedTotal: number;
  completedTotal: number;
  droppedTotal: number;
}) {
  const { t } = useTranslation('insights');
  const format = useFormat();
  const width = 100;
  const height = 44;
  const top = Math.max(
    ...weekly.flatMap((entry) => [entry.opened, entry.completed, entry.dropped]),
    1,
  );
  const slot = width / Math.max(weekly.length, 1);

  return (
    <figure className="space-y-3 rounded-lg border bg-card p-4">
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-fg">{t('actions.chart.title')}</span>
        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-xs bg-sky-600 dark:bg-sky-400" />
            {t('actions.chart.openedLegend')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-xs bg-emerald-600 dark:bg-emerald-500" />
            {t('actions.chart.completedLegend')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-xs bg-slate-400 dark:bg-slate-500" />
            {t('actions.chart.droppedLegend')}
          </span>
        </div>
      </figcaption>
      <svg
        role="img"
        aria-label={t('actions.chart.summary', {
          weeks: weekly.length,
          opened: openedTotal,
          completed: completedTotal,
          dropped: droppedTotal,
        })}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="h-24 w-full"
      >
        <line
          x1="0"
          x2={width}
          y1={height - 0.5}
          y2={height - 0.5}
          className="stroke-border"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
        {weekly.map((bucket, index) => {
          const usableHeight = height - 3;
          const groupStart = index * slot + slot * 0.1;
          const barWidth = slot * 0.24;
          const gap = slot * 0.04;
          const openedH = (bucket.opened / top) * usableHeight;
          const completedH = (bucket.completed / top) * usableHeight;
          const droppedH = (bucket.dropped / top) * usableHeight;
          return (
            <g key={bucket.weekStart}>
              {bucket.opened > 0 && (
                <rect
                  x={groupStart}
                  y={height - 1 - openedH}
                  width={barWidth}
                  height={openedH}
                  className="fill-sky-600 dark:fill-sky-400"
                />
              )}
              {bucket.completed > 0 && (
                <rect
                  x={groupStart + barWidth + gap}
                  y={height - 1 - completedH}
                  width={barWidth}
                  height={completedH}
                  className="fill-emerald-600 dark:fill-emerald-500"
                />
              )}
              {bucket.dropped > 0 && (
                <rect
                  x={groupStart + (barWidth + gap) * 2}
                  y={height - 1 - droppedH}
                  width={barWidth}
                  height={droppedH}
                  className="fill-slate-400 dark:fill-slate-500"
                />
              )}
            </g>
          );
        })}
      </svg>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">{t('common.showTable')}</summary>
        <div
          tabIndex={0}
          role="region"
          aria-label={t('actions.chart.tableCaption')}
          className="mt-2 overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <table className="w-full text-sm">
            <caption className="sr-only">{t('actions.chart.tableCaption')}</caption>
            <thead>
              <tr className="border-b text-left">
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {t('actions.chart.week')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {t('actions.chart.opened')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {t('actions.chart.completed')}
                </th>
                <th scope="col" className="py-1.5 pl-2 text-right font-medium">
                  {t('actions.chart.dropped')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {weekly.map((bucket) => (
                <tr key={bucket.weekStart}>
                  <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                    {format.date(bucket.weekStart)}
                  </th>
                  <td className="px-2 py-1.5 text-right tabular-nums">{format.number(bucket.opened)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {format.number(bucket.completed)}
                  </td>
                  <td className="py-1.5 pl-2 text-right tabular-nums">{format.number(bucket.dropped)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

/** Grouped bar chart comparing planned capacity, velocity and estimated points across sprints. */
function CapacityVelocityChart({
  sprints,
  averageCapacity,
  averageVelocity,
}: {
  sprints: CapacityVelocityPoint[];
  averageCapacity: number | null;
  averageVelocity: number | null;
}) {
  const { t } = useTranslation('insights');
  const format = useFormat();
  const width = 100;
  const height = 46;
  const hasEstimated = sprints.some((point) => point.estimatedPoints !== null);
  const top = Math.max(
    ...sprints.flatMap((point) => [
      point.plannedCapacityPoints ?? 0,
      point.velocityPoints ?? 0,
      point.estimatedPoints ?? 0,
    ]),
    1,
  );
  const slot = width / Math.max(sprints.length, 1);

  return (
    <figure className="space-y-3 rounded-lg border bg-card p-4">
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-fg">{t('capacity.chart.title')}</span>
        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-xs bg-indigo-600 dark:bg-indigo-400" />
            {t('capacity.chart.capacityLegend')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-xs bg-emerald-600 dark:bg-emerald-500" />
            {t('capacity.chart.velocityLegend')}
          </span>
          {hasEstimated && (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="inline-block size-2.5 rounded-xs bg-sky-500 dark:bg-sky-400" />
              {t('capacity.chart.estimatedLegend')}
            </span>
          )}
        </div>
      </figcaption>
      <svg
        role="img"
        aria-label={t('capacity.chart.summary', {
          count: sprints.length,
          capacity: averageCapacity !== null ? format.number(averageCapacity) : t('common.noData'),
          velocity: averageVelocity !== null ? format.number(averageVelocity) : t('common.noData'),
        })}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="h-28 w-full"
      >
        <line
          x1="0"
          x2={width}
          y1={height - 0.5}
          y2={height - 0.5}
          className="stroke-border"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
        {sprints.map((point, index) => {
          const usableHeight = height - 4;
          const seriesCount = hasEstimated ? 3 : 2;
          const groupWidth = slot * 0.76;
          const gap = slot * 0.04;
          const barWidth = (groupWidth - gap * (seriesCount - 1)) / seriesCount;
          const groupStart = index * slot + (slot - groupWidth) / 2;
          const plannedH = ((point.plannedCapacityPoints ?? 0) / top) * usableHeight;
          const velocityH = ((point.velocityPoints ?? 0) / top) * usableHeight;
          const estimatedH = ((point.estimatedPoints ?? 0) / top) * usableHeight;
          return (
            <g key={`${point.date}-${point.label}-${index}`}>
              {point.plannedCapacityPoints !== null && point.plannedCapacityPoints > 0 && (
                <rect
                  x={groupStart}
                  y={height - 1 - plannedH}
                  width={barWidth}
                  height={plannedH}
                  className="fill-indigo-600 dark:fill-indigo-400"
                />
              )}
              {point.velocityPoints !== null && point.velocityPoints > 0 && (
                <rect
                  x={groupStart + barWidth + gap}
                  y={height - 1 - velocityH}
                  width={barWidth}
                  height={velocityH}
                  className="fill-emerald-600 dark:fill-emerald-500"
                />
              )}
              {hasEstimated && point.estimatedPoints !== null && point.estimatedPoints > 0 && (
                <rect
                  x={groupStart + (barWidth + gap) * 2}
                  y={height - 1 - estimatedH}
                  width={barWidth}
                  height={estimatedH}
                  className="fill-sky-500 dark:fill-sky-400"
                />
              )}
            </g>
          );
        })}
      </svg>
      <div aria-hidden className="flex justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate">{sprints[0]?.label}</span>
        {sprints.length > 1 && <span className="truncate">{sprints[sprints.length - 1]?.label}</span>}
      </div>
      <details open className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">{t('common.showTable')}</summary>
        <div
          tabIndex={0}
          role="region"
          aria-label={t('capacity.chart.tableCaption')}
          className="mt-2 overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <table className="w-full text-sm">
            <caption className="sr-only">{t('capacity.chart.tableCaption')}</caption>
            <thead>
              <tr className="border-b text-left">
                <th scope="col" className="py-1.5 pr-3 font-medium">
                  {t('capacity.chart.sprint')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {t('capacity.chart.planned')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {t('capacity.chart.velocity')}
                </th>
                {hasEstimated && (
                  <th scope="col" className="px-2 py-1.5 text-right font-medium">
                    {t('capacity.chart.estimated')}
                  </th>
                )}
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {t('capacity.chart.availability')}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  {t('capacity.chart.confidence')}
                </th>
                <th scope="col" className="py-1.5 pl-2 text-right font-medium">
                  {t('capacity.chart.goalOutcome')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {sprints.map((point, index) => (
                <tr key={`${point.date}-${point.label}-${index}`}>
                  <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                    {point.sprintId ? (
                      <Link
                        to={`/sprints/${point.sprintId}`}
                        className="font-medium text-brand-text hover:underline"
                      >
                        {point.label}
                      </Link>
                    ) : point.capacityPlanId ? (
                      <Link
                        to={`/capacity/${point.capacityPlanId}`}
                        className="font-medium text-brand-text hover:underline"
                      >
                        {point.label}
                      </Link>
                    ) : (
                      point.label
                    )}
                  </th>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {point.plannedCapacityPoints !== null
                      ? t('common.points', { value: format.number(point.plannedCapacityPoints) })
                      : t('common.noData')}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {point.velocityPoints !== null
                      ? t('common.points', { value: format.number(point.velocityPoints) })
                      : t('common.noData')}
                  </td>
                  {hasEstimated && (
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {point.estimatedPoints !== null
                        ? t('common.points', { value: format.number(point.estimatedPoints) })
                        : t('common.noData')}
                    </td>
                  )}
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {point.availablePercent !== null
                      ? t('common.percent', { value: format.number(point.availablePercent) })
                      : t('common.noData')}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {point.confidenceAverage !== null
                      ? t('common.confidenceScore', { value: format.number(point.confidenceAverage) })
                      : t('common.noData')}
                  </td>
                  <td className="py-1.5 pl-2 text-right">
                    {point.goalOutcome ? (
                      <Badge variant="secondary">{t(`capacity.outcomes.${point.goalOutcome}`)}</Badge>
                    ) : (
                      <span className="text-muted-foreground">{t('common.noData')}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

/**
 * Privacy-preserving team insights page (OPE-113): strictly team-level trends
 * across estimation alignment, action-item follow-through, capacity & velocity,
 * and health-check history over a selectable time window.
 */
export function Insights() {
  const { t } = useTranslation('insights');
  const { t: tHealth } = useTranslation('health-checks');
  const healthText = useHealthText();
  const format = useFormat();
  const idPrefix = useId();
  const [searchParams, setSearchParams] = useSearchParams();
  const { teams, defaultTeamId, loaded: teamsLoaded } = useTeams();

  const rawWindow = searchParams.get('window') ?? undefined;
  const windowDays: InsightsWindowDays = parseInsightsWindow(rawWindow) ?? DEFAULT_INSIGHTS_WINDOW;

  const rawTeamParam = searchParams.get('team');
  const selectedTeam =
    rawTeamParam === 'organisation'
      ? ''
      : rawTeamParam && teams.some((team) => team.id === rawTeamParam)
        ? rawTeamParam
        : rawTeamParam === null
          ? (defaultTeamId ?? '')
          : '';

  const [insights, setInsights] = useState<TeamInsights>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!teamsLoaded) return;
    let cancelled = false;
    setError(undefined);
    const params = new URLSearchParams({ window: String(windowDays) });
    if (selectedTeam) params.set('team', selectedTeam);
    api<TeamInsights>('GET', `/api/insights?${params}`).then(
      (data) => {
        if (!cancelled) setInsights(data);
      },
      (failure: Error) => {
        if (!cancelled) setError(failure.message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [selectedTeam, windowDays, teamsLoaded]);

  const changeTeam = (nextTeam: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('team', nextTeam || 'organisation');
    setSearchParams(next, { replace: true });
  };

  const changeWindow = (nextWindow: InsightsWindowDays) => {
    const next = new URLSearchParams(searchParams);
    next.set('window', String(nextWindow));
    setSearchParams(next, { replace: true });
  };

  const healthHistory = insights?.healthChecks.history;
  const healthHistoryLines =
    healthHistory?.areas.map((area) => {
      const steps = healthHistory.checks.flatMap((_, index) => {
        const result = area.results[index];
        const verdict = result ? healthVerdict(result.ratings) : null;
        return verdict ? [healthText.rating(verdict)] : [];
      });
      const name = healthText.area(area).name;
      return steps.length === 0
        ? tHealth('history.noVotes', { area: name })
        : tHealth('history.line', { area: name, steps: steps.join(tHealth('history.then')) });
    }) ?? [];

  const activeSources =
    insights?.actionItems.bySource.filter(
      (entry) => entry.opened > 0 || entry.completed > 0 || entry.dropped > 0,
    ) ?? [];

  return (
    <div className="space-y-8">
      <PageTitle title={t('title')} />
      <PageHeader title={t('title')} description={t('description')} />

      <Alert>
        <ShieldCheck className="size-4" aria-hidden />
        <AlertTitle>{t('privacy.title')}</AlertTitle>
        <AlertDescription>{t('privacy.body')}</AlertDescription>
      </Alert>

      <div className="flex flex-wrap items-end gap-4">
        {teams.length > 0 && (
          <div className="w-full max-w-xs space-y-1.5">
            <Label htmlFor={`${idPrefix}-team`}>{t('controls.team')}</Label>
            <NativeSelect
              id={`${idPrefix}-team`}
              className="w-full"
              value={selectedTeam}
              onChange={(event) => changeTeam(event.target.value)}
            >
              <NativeSelectOption value="">{t('controls.wholeOrganisation')}</NativeSelectOption>
              {teams.map((entry) => (
                <NativeSelectOption key={entry.id} value={entry.id}>
                  {teamLabel(entry)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        )}
        <div className="w-full max-w-xs space-y-1.5">
          <Label htmlFor={`${idPrefix}-window`}>{t('controls.window')}</Label>
          <NativeSelect
            id={`${idPrefix}-window`}
            className="w-full"
            value={String(windowDays)}
            onChange={(event) => changeWindow(Number(event.target.value) as InsightsWindowDays)}
          >
            {INSIGHTS_WINDOWS.map((days) => (
              <NativeSelectOption key={days} value={String(days)}>
                {t('controls.windowOption', { days })}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>

      <ErrorMessage>{error}</ErrorMessage>

      {insights && (
        <Sections>
          {/* 1. Estimation alignment */}
          <Section title={t('estimation.title')} description={t('estimation.description')}>
            {insights.estimation.storiesCount === 0 ? (
              <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
                {t('estimation.empty')}
              </p>
            ) : (
              <div className="space-y-4">
                <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <MetricCard
                    label={t('estimation.metrics.agreementRate')}
                    value={
                      insights.estimation.firstRevealAgreementRate !== null
                        ? t('common.percent', {
                            value: format.number(insights.estimation.firstRevealAgreementRate),
                          })
                        : t('common.noData')
                    }
                  />
                  <MetricCard
                    label={t('estimation.metrics.storiesEstimated')}
                    value={format.number(insights.estimation.storiesCount)}
                  />
                  <MetricCard
                    label={t('estimation.metrics.splitVotes')}
                    value={format.number(insights.estimation.splitCount)}
                  />
                  <MetricCard
                    label={t('estimation.metrics.revoted')}
                    value={format.number(insights.estimation.revotedCount)}
                  />
                </dl>

                <EstimationChart
                  weekly={insights.estimation.weekly}
                  agreedTotal={insights.estimation.agreedFirstRevealCount}
                  splitTotal={insights.estimation.splitCount}
                  storiesTotal={insights.estimation.storiesCount}
                />

                <div className="grid gap-4 lg:grid-cols-2">
                  <DisagreementTable
                    title={t('estimation.disagreement.byLabelTitle')}
                    hint={t('estimation.disagreement.byLabelHint')}
                    emptyMessage={t('estimation.disagreement.emptyLabels')}
                    items={insights.estimation.disagreementByLabel}
                  />
                  <DisagreementTable
                    title={t('estimation.disagreement.byTypeTitle')}
                    emptyMessage={t('estimation.disagreement.emptyTypes')}
                    items={insights.estimation.disagreementByType}
                  />
                </div>
              </div>
            )}
          </Section>

          {/* 2. Action-item follow-through */}
          <Section title={t('actions.title')} description={t('actions.description')}>
            <div className="space-y-4">
              {insights.actionItems.openedCount === 0 &&
              insights.actionItems.completedCount === 0 &&
              insights.actionItems.droppedCount === 0 &&
              insights.actionItems.currentlyOpenCount === 0 ? (
                <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
                  {t('actions.empty')}
                </p>
              ) : (
                <>
                  <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <MetricCard
                      label={t('actions.metrics.opened')}
                      value={format.number(insights.actionItems.openedCount)}
                    />
                    <MetricCard
                      label={t('actions.metrics.completed')}
                      value={format.number(insights.actionItems.completedCount)}
                    />
                    <MetricCard
                      label={t('actions.metrics.dropped')}
                      value={format.number(insights.actionItems.droppedCount)}
                    />
                    <MetricCard
                      label={t('actions.metrics.currentlyOpen')}
                      value={format.number(insights.actionItems.currentlyOpenCount)}
                    />
                    <MetricCard
                      label={t('actions.metrics.completionRate')}
                      value={
                        insights.actionItems.completionRate !== null
                          ? t('common.percent', {
                              value: format.number(insights.actionItems.completionRate),
                            })
                          : t('common.noData')
                      }
                    />
                    <MetricCard
                      label={t('actions.metrics.medianClose')}
                      value={
                        insights.actionItems.medianDaysToClose !== null
                          ? t('common.days', {
                              count: insights.actionItems.medianDaysToClose,
                              value: format.number(insights.actionItems.medianDaysToClose),
                            })
                          : t('common.noData')
                      }
                    />
                  </dl>

                  <ActionItemsChart
                    weekly={insights.actionItems.weekly}
                    openedTotal={insights.actionItems.openedCount}
                    completedTotal={insights.actionItems.completedCount}
                    droppedTotal={insights.actionItems.droppedCount}
                  />

                  {activeSources.length > 0 && (
                    <div className="rounded-lg border bg-card p-4">
                      <h3 className="mb-2 font-medium text-fg">{t('actions.sources.title')}</h3>
                      <div
                        tabIndex={0}
                        className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="border-b text-left">
                              <th scope="col" className="py-1.5 pr-3 font-medium">
                                {t('actions.sources.source')}
                              </th>
                              <th scope="col" className="px-2 py-1.5 text-right font-medium">
                                {t('actions.chart.opened')}
                              </th>
                              <th scope="col" className="px-2 py-1.5 text-right font-medium">
                                {t('actions.chart.completed')}
                              </th>
                              <th scope="col" className="py-1.5 pl-2 text-right font-medium">
                                {t('actions.chart.dropped')}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y">
                            {activeSources.map((row) => (
                              <tr key={row.source}>
                                <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                                  {t(`actions.sources.${row.source}`)}
                                </th>
                                <td className="px-2 py-1.5 text-right tabular-nums">
                                  {format.number(row.opened)}
                                </td>
                                <td className="px-2 py-1.5 text-right tabular-nums">
                                  {format.number(row.completed)}
                                </td>
                                <td className="py-1.5 pl-2 text-right tabular-nums">
                                  {format.number(row.dropped)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
              <div>
                <Button asChild variant="outline" size="sm">
                  <Link to="/actions">
                    {t('actions.openList')}
                    <ArrowRight className="size-4" aria-hidden />
                  </Link>
                </Button>
              </div>
            </div>
          </Section>

          {/* 3. Capacity and velocity */}
          <Section title={t('capacity.title')} description={t('capacity.description')}>
            <div className="space-y-4">
              {insights.capacityVelocity.sprintCount === 0 &&
              insights.capacityVelocity.averageConfidence === null ? (
                <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
                  {t('capacity.empty')}
                </p>
              ) : (
                <>
                  <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                    <MetricCard
                      label={t('capacity.metrics.sprints')}
                      value={format.number(insights.capacityVelocity.sprintCount)}
                    />
                    <MetricCard
                      label={t('capacity.metrics.avgCapacity')}
                      value={
                        insights.capacityVelocity.averagePlannedCapacity !== null
                          ? t('common.points', {
                              value: format.number(insights.capacityVelocity.averagePlannedCapacity),
                            })
                          : t('common.noData')
                      }
                    />
                    <MetricCard
                      label={t('capacity.metrics.avgVelocity')}
                      value={
                        insights.capacityVelocity.averageVelocity !== null
                          ? t('common.points', {
                              value: format.number(insights.capacityVelocity.averageVelocity),
                            })
                          : t('common.noData')
                      }
                    />
                    <MetricCard
                      label={t('capacity.metrics.avgAvailability')}
                      value={
                        insights.capacityVelocity.averageAvailabilityPercent !== null
                          ? t('common.percent', {
                              value: format.number(
                                insights.capacityVelocity.averageAvailabilityPercent,
                              ),
                            })
                          : t('common.noData')
                      }
                    />
                    <MetricCard
                      label={t('capacity.metrics.avgConfidence')}
                      value={
                        insights.capacityVelocity.averageConfidence !== null
                          ? t('common.confidenceScore', {
                              value: format.number(insights.capacityVelocity.averageConfidence),
                            })
                          : t('common.noData')
                      }
                    />
                  </dl>

                  {insights.capacityVelocity.sprints.length > 0 && (
                    <CapacityVelocityChart
                      sprints={insights.capacityVelocity.sprints}
                      averageCapacity={insights.capacityVelocity.averagePlannedCapacity}
                      averageVelocity={insights.capacityVelocity.averageVelocity}
                    />
                  )}
                </>
              )}
              <div>
                <Button asChild variant="outline" size="sm">
                  <Link to="/capacity">
                    {t('capacity.openCapacity')}
                    <ArrowRight className="size-4" aria-hidden />
                  </Link>
                </Button>
              </div>
            </div>
          </Section>

          {/* 4. Health-check summary */}
          <Section title={t('health.title')} description={t('health.description')}>
            <div className="space-y-4">
              {insights.healthChecks.checkCount === 0 || !healthHistory ? (
                <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
                  {t('health.empty')}
                </p>
              ) : (
                <>
                  <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
                    <MetricCard
                      label={t('health.metrics.checks')}
                      value={format.number(insights.healthChecks.checkCount)}
                    />
                    <MetricCard
                      label={t('health.metrics.latestGreen')}
                      value={
                        insights.healthChecks.latestCounts
                          ? format.number(insights.healthChecks.latestCounts.green)
                          : t('common.noData')
                      }
                    />
                    <MetricCard
                      label={t('health.metrics.latestAmber')}
                      value={
                        insights.healthChecks.latestCounts
                          ? format.number(insights.healthChecks.latestCounts.amber)
                          : t('common.noData')
                      }
                    />
                    <MetricCard
                      label={t('health.metrics.latestRed')}
                      value={
                        insights.healthChecks.latestCounts
                          ? format.number(insights.healthChecks.latestCounts.red)
                          : t('common.noData')
                      }
                    />
                    <MetricCard
                      label={t('health.metrics.improving')}
                      value={
                        insights.healthChecks.improvingAreas !== null
                          ? format.number(insights.healthChecks.improvingAreas)
                          : t('common.noData')
                      }
                    />
                    <MetricCard
                      label={t('health.metrics.declining')}
                      value={
                        insights.healthChecks.decliningAreas !== null
                          ? format.number(insights.healthChecks.decliningAreas)
                          : t('common.noData')
                      }
                    />
                  </dl>

                  {/* Accessible screen-reader text summary matching HealthHistory.tsx */}
                  <ul className="sr-only" aria-label={tHealth('history.listLabel')}>
                    {healthHistoryLines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>

                  {/* Visual dot grid matching HealthHistory.tsx */}
                  <div aria-hidden className="overflow-x-auto rounded-lg border bg-card">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b text-left">
                          <th className="px-3 py-2 font-medium">{tHealth('history.area')}</th>
                          {healthHistory.checks.map((check) => (
                            <th
                              key={check.id}
                              className="px-2 py-2 text-center font-normal"
                              title={check.name}
                            >
                              <span className="block max-w-24 truncate">{check.name}</span>
                              <span className="block text-xs text-muted-foreground">
                                {format.date(check.createdAt, { dateStyle: 'short' })}
                              </span>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {healthHistory.areas.map((area) => (
                          <tr key={area.name}>
                            <th scope="row" className="px-3 py-2 text-left font-normal">
                              {healthText.area(area).name}
                            </th>
                            {area.results.map((result, index) => {
                              const verdict = result ? healthVerdict(result.ratings) : null;
                              return (
                                <td key={index} className="px-2 py-2 text-center">
                                  {verdict && result ? (
                                    <span
                                      title={tHealth('history.dotTitle', {
                                        rating: healthText.rating(verdict),
                                        line: healthText.resultLine(result),
                                      })}
                                      className={cn(
                                        'inline-block size-4 rounded-full',
                                        healthDotStyle[verdict],
                                      )}
                                    />
                                  ) : (
                                    <span className="text-muted-foreground">{t('common.noData')}</span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Accessible tabular alternative with exact vote counts */}
                  <details className="text-sm">
                    <summary className="cursor-pointer text-muted-foreground">
                      {t('health.table.showFigures')}
                    </summary>
                    <div
                      tabIndex={0}
                      role="region"
                      aria-label={t('health.table.caption')}
                      className="mt-2 overflow-x-auto rounded-lg border bg-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      <table className="w-full text-sm">
                        <caption className="sr-only">{t('health.table.caption')}</caption>
                        <thead>
                          <tr className="border-b text-left">
                            <th scope="col" className="px-3 py-2 font-medium">
                              {t('health.table.area')}
                            </th>
                            {healthHistory.checks.map((check) => (
                              <th key={check.id} scope="col" className="px-3 py-2 font-medium">
                                {check.name}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y">
                          {healthHistory.areas.map((area) => (
                            <tr key={area.name}>
                              <th scope="row" className="px-3 py-2 text-left font-normal">
                                {healthText.area(area).name}
                              </th>
                              {area.results.map((result, index) => (
                                <td key={index} className="px-3 py-2 tabular-nums">
                                  {result && result.votes > 0
                                    ? t('health.table.counts', {
                                        green: result.ratings.green,
                                        amber: result.ratings.amber,
                                        red: result.ratings.red,
                                      })
                                    : t('common.noData')}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                </>
              )}
              <div>
                <Button asChild variant="outline" size="sm">
                  <Link to="/health-checks/history">
                    {t('health.openHistory')}
                    <ArrowRight className="size-4" aria-hidden />
                  </Link>
                </Button>
              </div>
            </div>
          </Section>
        </Sections>
      )}
    </div>
  );
}
