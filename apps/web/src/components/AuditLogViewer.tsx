import {
  INSTANCE_AUDIT_ACTIONS,
  ORG_AUDIT_ACTIONS,
  type AuditAction,
  type AuditEventView,
  type AuditExportFormat,
  type AuditLogPage,
} from '@openscrum/shared';
import { Download } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api } from '../api.ts';
import { useFormat } from '../i18n/index.ts';
import { ErrorMessage } from '../ui.tsx';

const PAGE_SIZE = 25;

const actionKey = (action: AuditAction) => action.replaceAll('.', '_');

/** Formats strictly sanitised event metadata into a short, readable summary. */
function useDescribeEvent() {
  const { t } = useTranslation('settings');
  return (event: AuditEventView): string => {
    const meta = event.metadata;
    const str = (key: string) => (typeof meta[key] === 'string' ? (meta[key] as string) : null);
    const arr = (key: string) =>
      Array.isArray(meta[key]) ? (meta[key] as unknown[]).filter((v): v is string => typeof v === 'string') : [];

    switch (event.action) {
      case 'member.invited':
      case 'member.invitation_cancelled': {
        const email = str('email');
        const role = str('role');
        if (email && role) return t('auditLog.details.invitationWithRole', { email, role });
        return email ?? '';
      }
      case 'member.removed': {
        const person = str('memberName') ?? str('memberEmail') ?? '';
        const role = str('role');
        if (person && role) return t('auditLog.details.memberWithRole', { person, role });
        return person;
      }
      case 'member.role_changed':
      case 'ownership.transferred': {
        const person = str('memberName') ?? str('memberEmail') ?? '';
        const previousRole = str('previousRole');
        const newRole = str('newRole');
        if (person && previousRole && newRole) {
          return t('auditLog.details.roleChange', { person, from: previousRole, to: newRole });
        }
        if (newRole) return t('auditLog.details.roleSet', { role: newRole });
        return person;
      }
      case 'team.created':
      case 'team.deleted': {
        const name = str('name');
        const key = str('key');
        if (name && key) return `${name} (${key})`;
        return name ?? '';
      }
      case 'tracker.connected':
      case 'tracker.disconnected': {
        const provider = str('provider') ?? event.targetId ?? '';
        const label = str('label');
        return label ? `${provider}: ${label}` : provider;
      }
      case 'webhook.added':
      case 'webhook.removed':
      case 'instance.webhook_added':
      case 'instance.webhook_removed': {
        const host = str('host') ?? '';
        const events = arr('events');
        if (host && events.length > 0) {
          return t('auditLog.details.webhookEvents', { host, count: events.length });
        }
        return host;
      }
      case 'chat_channel.added':
      case 'chat_channel.removed': {
        const teamName = str('teamName');
        const provider = str('provider');
        const hint = str('urlHint');
        return [teamName, provider, hint].filter(Boolean).join(' · ');
      }
      case 'api_token.created':
      case 'api_token.revoked': {
        const name = str('name');
        const scope = str('scope');
        const hint = str('hint');
        return [name, scope, hint ? `${hint}…` : null].filter(Boolean).join(' · ');
      }
      case 'retention.updated': {
        const parts: string[] = [];
        if (meta.enabled === true && typeof meta.days === 'number') {
          parts.push(t('auditLog.details.retentionMeetings', { count: meta.days }));
        } else {
          parts.push(t('auditLog.details.retentionMeetingsOff'));
        }
        if (typeof meta.auditRetentionDays === 'number') {
          parts.push(t('auditLog.details.retentionAudit', { count: meta.auditRetentionDays }));
        } else {
          parts.push(t('auditLog.details.retentionAuditForever'));
        }
        return parts.join(' · ');
      }
      case 'meeting.deleted': {
        const meetingType = str('meetingType');
        const name = str('name');
        const typeLabel = meetingType
          ? t(`auditLog.meetingTypes.${meetingType}`, { defaultValue: meetingType })
          : '';
        return [typeLabel, name].filter(Boolean).join(': ');
      }
      case 'instance.settings_updated': {
        const updated = arr('updatedKeys');
        const removed = arr('removedKeys');
        const parts: string[] = [];
        if (updated.length > 0) {
          parts.push(t('auditLog.details.settingsUpdated', { keys: updated.join(', ') }));
        }
        if (removed.length > 0) {
          parts.push(t('auditLog.details.settingsRemoved', { keys: removed.join(', ') }));
        }
        return parts.join(' · ');
      }
      case 'instance.password_reset_link_created': {
        const targetEmail = str('targetEmail');
        return targetEmail ? t('auditLog.details.resetLinkFor', { email: targetEmail }) : '';
      }
      case 'organisation.quotas_updated': {
        const planLabel = str('planLabel');
        const billingStatus = str('billingStatus');
        return [planLabel, billingStatus].filter(Boolean).join(' · ');
      }
      default:
        return '';
    }
  };
}

/**
 * Filterable, paginated, exportable audit log viewer shared between
 * Organisation Settings (`scope="organisation"`) and the Operator Dashboard
 * (`scope="instance"`).
 */
export function AuditLogViewer({
  scope,
  refreshed = 0,
}: {
  scope: 'organisation' | 'instance';
  /** Incremented by the parent (e.g. Operator Dashboard refresh) to reload data. */
  refreshed?: number;
}) {
  const { t } = useTranslation('settings');
  const format = useFormat();
  const describe = useDescribeEvent();
  const baseId = useId();

  const [actorId, setActorId] = useState('');
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<AuditLogPage>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  const endpoint = scope === 'instance' ? '/api/operator/audit-log' : '/api/audit-log';
  const exportEndpoint = scope === 'instance' ? '/api/operator/audit-log/export' : '/api/audit-log/export';
  const availableActions: readonly AuditAction[] =
    scope === 'instance' ? INSTANCE_AUDIT_ACTIONS : ORG_AUDIT_ACTIONS;

  const filterParams = () => {
    const params = new URLSearchParams();
    if (actorId) params.set('actorId', actorId);
    if (action) params.set('action', action);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    return params;
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const params = new URLSearchParams();
    if (actorId) params.set('actorId', actorId);
    if (action) params.set('action', action);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    params.set('limit', String(PAGE_SIZE));
    params.set('offset', String(offset));

    api<AuditLogPage>('GET', `${endpoint}?${params}`).then(
      (page) => {
        if (cancelled) return;
        setResult(page);
        setError(undefined);
        setLoading(false);
      },
      (failure: Error) => {
        if (cancelled) return;
        setError(failure.message);
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [endpoint, actorId, action, from, to, offset, refreshed]);

  const hasFilters = Boolean(actorId || action || from || to);

  const exportUrl = (exportFormat: AuditExportFormat) => {
    const params = filterParams();
    params.set('format', exportFormat);
    return `${exportEndpoint}?${params}`;
  };

  const resetFilters = () => {
    setActorId('');
    setAction('');
    setFrom('');
    setTo('');
    setOffset(0);
  };

  const total = result?.total ?? 0;
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-actor`}>{t('auditLog.filters.actor')}</Label>
          <NativeSelect
            id={`${baseId}-actor`}
            className="w-full"
            value={actorId}
            onChange={(event) => {
              setActorId(event.target.value);
              setOffset(0);
            }}
          >
            <NativeSelectOption value="">{t('auditLog.filters.allActors')}</NativeSelectOption>
            {result?.actors.map((actor) => (
              <NativeSelectOption key={actor.id} value={actor.id}>
                {actor.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-action`}>{t('auditLog.filters.eventType')}</Label>
          <NativeSelect
            id={`${baseId}-action`}
            className="w-full"
            value={action}
            onChange={(event) => {
              setAction(event.target.value);
              setOffset(0);
            }}
          >
            <NativeSelectOption value="">{t('auditLog.filters.allEvents')}</NativeSelectOption>
            {availableActions.map((item) => (
              <NativeSelectOption key={item} value={item}>
                {t(`auditLog.actions.${actionKey(item)}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-from`}>{t('auditLog.filters.from')}</Label>
          <Input
            id={`${baseId}-from`}
            type="date"
            value={from}
            onChange={(event) => {
              setFrom(event.target.value);
              setOffset(0);
            }}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-to`}>{t('auditLog.filters.to')}</Label>
          <Input
            id={`${baseId}-to`}
            type="date"
            value={to}
            onChange={(event) => {
              setTo(event.target.value);
              setOffset(0);
            }}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {hasFilters && (
            <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
              {t('auditLog.filters.clear')}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <a href={exportUrl('csv')} download>
              <Download className="size-4" aria-hidden />
              {t('auditLog.exportCsv')}
            </a>
          </Button>
          <Button asChild variant="outline" size="sm">
            <a href={exportUrl('json')} download>
              <Download className="size-4" aria-hidden />
              {t('auditLog.exportJson')}
            </a>
          </Button>
        </div>
      </div>

      <ErrorMessage>{error}</ErrorMessage>

      <div
        tabIndex={0}
        role="region"
        aria-label={scope === 'instance' ? t('auditLog.instanceCaption') : t('auditLog.caption')}
        className="overflow-x-auto rounded-lg border bg-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <table className="w-full text-sm">
          <caption className="sr-only">
            {scope === 'instance' ? t('auditLog.instanceCaption') : t('auditLog.caption')}
          </caption>
          <thead>
            <tr className="border-b text-left">
              <th scope="col" className="px-3 py-2 font-medium whitespace-nowrap">
                {t('auditLog.columns.time')}
              </th>
              <th scope="col" className="px-3 py-2 font-medium whitespace-nowrap">
                {t('auditLog.columns.event')}
              </th>
              <th scope="col" className="px-3 py-2 font-medium whitespace-nowrap">
                {t('auditLog.columns.actor')}
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('auditLog.columns.details')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {result?.events.map((event) => {
              const details = describe(event);
              return (
                <tr key={event.id}>
                  <th scope="row" className="px-3 py-2.5 text-left font-normal whitespace-nowrap text-muted-foreground">
                    <time dateTime={event.createdAt}>{format.dateTime(event.createdAt)}</time>
                  </th>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <Badge variant="secondary">{t(`auditLog.actions.${actionKey(event.action)}`)}</Badge>
                  </td>
                  <td className="max-w-56 truncate px-3 py-2.5">
                    {event.actorLabel ?? t('auditLog.systemActor')}
                  </td>
                  <td className="max-w-sm px-3 py-2.5 break-words text-muted-foreground">
                    {details || '—'}
                  </td>
                </tr>
              );
            })}
            {!loading && result?.events.length === 0 && (
              <tr>
                <td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">
                  {hasFilters ? t('auditLog.noMatch') : t('auditLog.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {total > PAGE_SIZE && (
        <nav aria-label={t('auditLog.pagesLabel')} className="flex items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">
            {t('auditLog.pageSummary', {
              page,
              lastPage,
              count: total,
              total: format.number(total),
            })}
          </span>
          <span className="flex gap-2">
            {offset > 0 && (
              <Button variant="outline" size="sm" onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                {t('auditLog.previous')}
              </Button>
            )}
            {offset + PAGE_SIZE < total && (
              <Button variant="outline" size="sm" onClick={() => setOffset(offset + PAGE_SIZE)}>
                {t('auditLog.next')}
              </Button>
            )}
          </span>
        </nav>
      )}
    </div>
  );
}
