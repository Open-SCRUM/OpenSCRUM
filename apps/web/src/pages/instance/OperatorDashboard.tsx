import {
  OPERATOR_FUNNEL_PERIODS,
  type OperatorErrorGroup,
  type OperatorFunnel,
  type OperatorFunnelPeriod,
  type OperatorHeadline,
  type OperatorOrganisations,
  type OperatorOrganisationSort,
  type OperatorOverview,
} from '@openscrum/shared';
import { ArrowDown, ArrowUp, RefreshCw } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api } from '../../api.ts';
import { AuditLogViewer } from '../../components/AuditLogViewer.tsx';
import { useFormat } from '../../i18n/index.ts';
import { ErrorMessage, PageHeader, Section, Sections } from '../../ui.tsx';
import { BarChart } from './charts/BarChart.tsx';
import { FunnelChart } from './charts/FunnelChart.tsx';
import { Sparkline } from './charts/Sparkline.tsx';

// STAND-UPS: add 'stand-up' to the meetings.types messages here once their
// table is counted by the server (see MEETINGS in apps/server/src/operator-dashboard.ts).

function useWhen() {
  const { t } = useTranslation('instance');
  const format = useFormat();
  return (value: string | null) => (value ? format.dateTime(value) : t('operator.never'));
}

function useBytes() {
  const { t } = useTranslation('instance');
  const format = useFormat();
  return (size: number) => {
    if (size < 1024) return t('operator.size.bytes', { count: size, size: format.number(size) });
    const units = ['KB', 'MB', 'GB', 'TB'];
    let unit = -1;
    do {
      size /= 1024;
      unit++;
    } while (size >= 1024 && unit < units.length - 1);
    return `${format.number(size, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${units[unit]}`;
  };
}

/** What an instance administrator uses to see how the install is used and how it is doing. */
export function OperatorDashboard() {
  const { t } = useTranslation('instance');
  const format = useFormat();
  const when = useWhen();
  const [overview, setOverview] = useState<OperatorOverview>();
  const [error, setError] = useState<string>();
  // Goes up when Refresh is pressed, so that everything below asks again.
  const [refreshed, setRefreshed] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    api<OperatorOverview>('GET', '/api/instance/operator').then(setOverview, (failure: Error) =>
      setError(failure.message),
    );
  }, [refreshed]);

  async function refresh() {
    setRefreshing(true);
    try {
      await api('POST', '/api/instance/operator/refresh');
      setRefreshed((count) => count + 1);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setRefreshing(false);
    }
  }

  if (error) return <ErrorMessage>{error}</ErrorMessage>;
  if (!overview) return null;

  return (
    <>
      <PageHeader
        title={t('operator.title')}
        description={t('operator.description')}
      >
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <span>{t('operator.counted', { when: when(overview.generatedAt) })}</span>
          <Button variant="outline" onClick={refresh} disabled={refreshing}>
            <RefreshCw className={refreshing ? 'animate-spin' : undefined} data-icon="inline-start" />
            {t('operator.refresh')}
          </Button>
        </div>
      </PageHeader>
      <Sections>
        <Section
          title={t('headline.title')}
          description={t('headline.description')}
        >
          <div className="grid gap-4">
            {overview.headline.map((headline) => (
              <HeadlineCard key={headline.metric} headline={headline} />
            ))}
          </div>
        </Section>
        <Section
          title={t('meetings.title')}
          description={t('meetings.description')}
        >
          <div className="grid gap-8 sm:grid-cols-2">
            {overview.meetingsByType.map(({ type, counts }) => (
              <BarChart key={type} title={t(`meetings.types.${type}`)} categories={overview.weeks} values={counts} />
            ))}
          </div>
        </Section>
        <Section
          title={t('features.title')}
          description={t('features.description', {
            count: overview.organisationCount,
            total: format.number(overview.organisationCount),
          })}
        >
          <ul className="divide-y rounded-lg border bg-card">
            {overview.features.map((feature) => (
              <li key={feature.id} className="flex items-baseline justify-between gap-4 px-4 py-2.5">
                <span>{t(`features.items.${feature.id}`, { defaultValue: feature.label })}</span>
                <span className="tabular-nums">
                  <strong className="font-semibold">{format.number(feature.organisations)}</strong>
                  <span className="text-muted-foreground">
                    {' '}
                    {overview.organisationCount > 0
                      ? `(${format.number(Math.round((feature.organisations / overview.organisationCount) * 100) / 100, { style: 'percent' })})`
                      : ''}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </Section>
        {overview.multiTenant && (
          <Section
            title={t('funnel.title')}
            description={t('funnel.description')}
          >
            <Funnel refreshed={refreshed} />
          </Section>
        )}
        <Section title={t('health.title')} description={t('health.description')}>
          <Health health={overview.health} />
        </Section>
        <Section
          title={t('errors.title')}
          description={
            <Trans
              t={t}
              i18nKey="errors.description"
              components={{
                a: <a className="text-brand-text underline underline-offset-4" href={ERRORS_DOCS} target="_blank" rel="noreferrer" />,
              }}
            />
          }
        >
          <RecentErrors refreshed={refreshed} />
        </Section>
        <Section
          title={t('auditLog.title')}
          description={t('auditLog.description')}
        >
          <AuditLogViewer scope="instance" refreshed={refreshed} />
        </Section>
        {overview.multiTenant && (
          <Section
            title={t('organisations.title')}
            description={t('organisations.description')}
          >
            <Organisations refreshed={refreshed} />
          </Section>
        )}
      </Sections>
    </>
  );
}

function HeadlineCard({ headline }: { headline: OperatorHeadline }) {
  const { t } = useTranslation('instance');
  const format = useFormat();
  const label = t(`metrics.${headline.metric}.label`);
  const periods = [
    { key: 'last7Days', value: headline.last7Days, trend: headline.trend.last7Days },
    { key: 'last30Days', value: headline.last30Days, trend: headline.trend.last30Days },
    { key: 'allTime', value: headline.allTime, trend: headline.trend.allTime },
  ] as const;
  return (
    <div className="rounded-lg border bg-card p-4">
      <h3 className="font-medium">{label}</h3>
      <p className="text-sm text-muted-foreground">{t(`metrics.${headline.metric}.hint`)}</p>
      <dl className="mt-3 grid gap-4 sm:grid-cols-3">
        {periods.map((period) => (
          <div key={period.key} className="space-y-1">
            <dt className="text-sm text-muted-foreground">{t(`headline.periods.${period.key}`)}</dt>
            <dd className="text-2xl font-semibold tabular-nums">{format.number(period.value)}</dd>
            <Sparkline
              values={period.trend}
              description={t(`headline.trend.${period.key}`, { label, values: period.trend.join(', ') })}
            />
          </div>
        ))}
      </dl>
    </div>
  );
}

function Funnel({ refreshed }: { refreshed: number }) {
  const { t } = useTranslation('instance');
  const [period, setPeriod] = useState<OperatorFunnelPeriod>('30');
  const [funnel, setFunnel] = useState<OperatorFunnel>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    api<OperatorFunnel>('GET', `/api/instance/operator/funnel?period=${period}`).then(setFunnel, (failure: Error) =>
      setError(failure.message),
    );
  }, [period, refreshed]);

  return (
    <div className="space-y-5">
      <label className="flex items-center gap-3 text-sm">
        {t('funnel.signUpsIn')}
        <NativeSelect value={period} onChange={(event) => setPeriod(event.target.value as OperatorFunnelPeriod)}>
          {OPERATOR_FUNNEL_PERIODS.map((option) => (
            <NativeSelectOption key={option} value={option}>
              {t(`funnel.periods.${option}`)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      {error ? <ErrorMessage>{error}</ErrorMessage> : funnel && <FunnelChart steps={funnel.steps} />}
    </div>
  );
}

function Health({ health }: { health: OperatorOverview['health'] }) {
  const { t } = useTranslation('instance');
  const format = useFormat();
  const when = useWhen();
  const bytes = useBytes();
  const { email, realtime } = health;
  const emailProvider = email.provider ? t(`email.providers.${email.provider}`) : t('health.noProvider');
  return (
    <div className="space-y-6">
      <dl className="divide-y rounded-lg border bg-card">
        <Row label={t('health.email')}>
          {emailProvider}
          {email.sender && <span className="text-muted-foreground"> {t('health.sentFrom', { sender: email.sender })}</span>}
        </Row>
        <Row label={t('health.lastSent')}>
          {when(email.lastSentAt)}
          <span className="block text-sm text-muted-foreground">{t('health.sinceStart')}</span>
        </Row>
        <Row label={t('health.lastError')}>
          {email.lastError ? (
            <>
              {email.lastError.message}
              <span className="block text-sm text-muted-foreground">{when(email.lastError.at)}</span>
            </>
          ) : (
            t('health.noError')
          )}
        </Row>
        <Row label={t('health.webhooksFailing')}>{format.number(health.webhooks.failing)}</Row>
        <Row label={t('health.webhooksTurnedOff')}>{format.number(health.webhooks.turnedOff)}</Row>
        <Row label={t('health.trackersToReconnect')}>{format.number(health.trackersToReconnect)}</Row>
        <Row label={t('health.databaseSize')}>{bytes(health.databaseBytes)}</Row>
        <Row label={t('health.version')}>{health.version ?? t('health.versionNotSet')}</Row>
        {realtime.instances !== null && (
          <Row label={t('health.serverInstances')}>{format.number(realtime.instances)}</Row>
        )}
      </dl>
      <div className="space-y-2">
        <h3 className="font-medium">{t('health.jobs.title')}</h3>
        {health.jobs.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('health.jobs.none')}</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border bg-card">
            <table className="w-full text-sm">
              <caption className="sr-only">{t('health.jobs.caption')}</caption>
              <thead>
                <tr className="border-b text-left">
                  <th scope="col" className="px-3 py-2 font-medium">{t('health.jobs.job')}</th>
                  <th scope="col" className="px-3 py-2 font-medium">{t('health.jobs.lastRun')}</th>
                  <th scope="col" className="px-3 py-2 font-medium">{t('health.jobs.outcome')}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {health.jobs.map((job) => (
                  <tr key={job.name}>
                    <th scope="row" className="px-3 py-2 text-left font-normal">{job.name}</th>
                    <td className="px-3 py-2">{when(job.finishedAt)}</td>
                    <td className={job.ok ? 'px-3 py-2' : 'px-3 py-2 text-destructive'}>
                      {job.ok ? t('health.jobs.wentWell') : t('health.jobs.failed', { error: job.error })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words sm:text-right">{children}</dd>
    </div>
  );
}

/** What is recorded and what is not, on the project's own documentation site so that it works from any install. */
const ERRORS_DOCS = 'https://docs.open-scrum.com/self-hosting/operator-dashboard#recent-errors';

/** A commit as its short form, as Git shows it; any other release as it is. */
const shortRelease = (release: string) => (/^[0-9a-f]{40}$/.test(release) ? release.slice(0, 7) : release);

/** The errors of the last 7 days, grouped; opening one shows its latest stack. Asked for afresh, not kept. */
function RecentErrors({ refreshed }: { refreshed: number }) {
  const { t } = useTranslation('instance');
  const format = useFormat();
  const [groups, setGroups] = useState<OperatorErrorGroup[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    api<OperatorErrorGroup[]>('GET', '/api/instance/operator/errors').then(setGroups, (failure: Error) =>
      setError(failure.message),
    );
  }, [refreshed]);

  if (error) return <ErrorMessage>{error}</ErrorMessage>;
  if (!groups) return null;
  if (groups.length === 0) return <p className="text-sm text-muted-foreground">{t('errors.none')}</p>;

  return (
    <ul className="divide-y rounded-lg border bg-card">
      {groups.map((group) => (
        <li key={`${group.source}:${group.message}`}>
          <details>
            <summary className="flex cursor-pointer flex-col gap-1 px-4 py-2.5 text-sm pointer-coarse:min-h-12">
              <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <Badge variant={group.source === 'server' ? 'destructive' : 'secondary'}>
                  {t(`errors.sources.${group.source}`)}
                </Badge>
                <span className="min-w-0 flex-1 font-medium wrap-anywhere">{group.message}</span>
                <span className="tabular-nums">
                  {t('errors.times', { count: group.count, total: format.number(group.count) })}
                </span>
              </span>
              <span className="flex flex-wrap gap-x-4 gap-y-0.5 text-muted-foreground">
                <span>
                  {t('errors.seen', { first: format.dateTime(group.firstSeen), last: format.dateTime(group.lastSeen) })}
                </span>
                {group.route && (
                  <span className="wrap-anywhere">
                    {t('errors.route', { route: group.method ? `${group.method} ${group.route}` : group.route })}
                  </span>
                )}
                <span>{t('errors.release', { release: shortRelease(group.release) })}</span>
              </span>
            </summary>
            <div className="px-4 pb-4">
              {group.stack ? (
                <pre
                  aria-label={t('errors.latestStack')}
                  className="max-h-96 overflow-auto rounded-lg border bg-muted/40 p-3 text-xs whitespace-pre"
                >
                  {group.stack}
                </pre>
              ) : (
                <p className="text-sm text-muted-foreground">{t('errors.noStack')}</p>
              )}
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

const COLUMNS: { sort: OperatorOrganisationSort; numeric?: boolean }[] = [
  { sort: 'name' },
  { sort: 'createdAt' },
  { sort: 'members', numeric: true },
  { sort: 'lastMeetingAt' },
];

function Organisations({ refreshed }: { refreshed: number }) {
  const { t } = useTranslation('instance');
  const format = useFormat();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<OperatorOrganisationSort>('name');
  const [descending, setDescending] = useState(false);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<OperatorOrganisations>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    // Waits for a pause in typing before asking.
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ search, sort, direction: descending ? 'desc' : 'asc', page: String(page) });
      api<OperatorOrganisations>('GET', `/api/instance/operator/organisations?${query}`).then(
        setResult,
        (failure: Error) => setError(failure.message),
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [search, sort, descending, page, refreshed]);

  function sortBy(column: OperatorOrganisationSort) {
    setPage(1);
    if (column === sort) setDescending(!descending);
    else {
      setSort(column);
      setDescending(false);
    }
  }

  if (error) return <ErrorMessage>{error}</ErrorMessage>;
  const lastPage = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;

  return (
    <div className="space-y-4">
      <Input
        type="search"
        aria-label={t('organisations.searchLabel')}
        placeholder={t('organisations.searchPlaceholder')}
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
          setPage(1);
        }}
        className="sm:max-w-xs"
      />
      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full text-sm">
          <caption className="sr-only">{t('organisations.title')}</caption>
          <thead>
            <tr className="border-b text-left">
              {COLUMNS.map((column) => (
                <th
                  key={column.sort}
                  scope="col"
                  aria-sort={sort === column.sort ? (descending ? 'descending' : 'ascending') : 'none'}
                  className={`px-3 py-2 font-medium ${column.numeric ? 'text-right' : ''}`}
                >
                  <button type="button" onClick={() => sortBy(column.sort)} className="inline-flex items-center gap-1 whitespace-nowrap">
                    {t(`organisations.columns.${column.sort}`)}
                    {sort === column.sort &&
                      (descending ? <ArrowDown className="size-3.5" aria-hidden /> : <ArrowUp className="size-3.5" aria-hidden />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {result?.rows.map((row, index) => (
              <tr key={`${row.name}-${row.createdAt}-${index}`}>
                <th scope="row" className="max-w-56 truncate px-3 py-2 text-left font-normal">{row.name}</th>
                <td className="px-3 py-2 whitespace-nowrap">{format.date(row.createdAt)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{format.number(row.members)}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {row.lastMeetingAt ? format.date(row.lastMeetingAt) : t('operator.never')}
                </td>
              </tr>
            ))}
            {result?.rows.length === 0 && (
              <tr>
                <td colSpan={COLUMNS.length} className="px-3 py-4 text-center text-muted-foreground">
                  {t('organisations.noMatch')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {result && result.total > result.pageSize && (
        <nav aria-label={t('organisations.pagesLabel')} className="flex items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">
            {t('organisations.pageSummary', {
              page: result.page,
              lastPage,
              count: result.total,
              total: format.number(result.total),
            })}
          </span>
          <span className="flex gap-2">
            {result.page > 1 && (
              <Button variant="outline" onClick={() => setPage(result.page - 1)}>
                {t('organisations.previous')}
              </Button>
            )}
            {result.page < lastPage && (
              <Button variant="outline" onClick={() => setPage(result.page + 1)}>
                {t('organisations.next')}
              </Button>
            )}
          </span>
        </nav>
      )}
    </div>
  );
}
