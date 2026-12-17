import type { OrganisationQuotaView } from '@openscrum/shared';
import { ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '../api.ts';
import { ErrorMessage, Section } from '../ui.tsx';

function UsageRow({
  label,
  used,
  limit,
  over,
  note,
}: {
  label: string;
  used: number;
  limit: number;
  over: boolean;
  note?: string;
}) {
  const { t } = useTranslation('settings');
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div className="space-y-1.5 rounded-lg border border-hairline bg-panel px-3.5 py-3">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium text-fg">{label}</span>
        <span className={over ? 'font-medium text-destructive' : 'tabular-nums text-fg-secondary'}>
          {limit > 0 ? `${used} / ${limit}` : t('plan.usage.unlimited', { count: used })}
        </span>
      </div>
      {limit > 0 && (
        <div className="h-1.5 overflow-hidden rounded-full bg-raised" aria-hidden="true">
          <div
            className={over ? 'h-full rounded-full bg-destructive' : 'h-full rounded-full bg-primary'}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
      {note && <p className="text-xs text-fg-muted">{note}</p>}
    </div>
  );
}

/** Organisation usage, quotas and optional link to an external plan portal. */
export function UsageAndPlan() {
  const { t } = useTranslation('settings');
  const [info, setInfo] = useState<OrganisationQuotaView>();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<OrganisationQuotaView>('GET', '/api/organisation/quotas').then(
      setInfo,
      (err) => setError(err instanceof Error ? err.message : String(err)),
    );
  }, []);

  // Self-hosted installs with default unlimited quotas and no external portal
  // render nothing so the section stays hidden.
  if (!info) return null;
  const hasAnyLimit =
    info.limits.teams > 0 ||
    info.limits.members > 0 ||
    info.limits.meetings > 0 ||
    info.limits.stories > 0;
  if (!info.billingPortalAvailable && !hasAnyLimit && !info.planLabel) return null;

  const openPortal = async () => {
    setOpening(true);
    setError(undefined);
    try {
      const { url } = await api<{ url: string }>('POST', '/api/organisation/billing-session');
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setOpening(false);
    }
  };

  const anyOverLimit =
    info.overLimit.teams ||
    info.overLimit.members ||
    info.overLimit.meetings ||
    info.overLimit.stories;

  return (
    <Section title={t('plan.title')} description={t('plan.description')}>
      <div className="space-y-5">
        {(info.planLabel || info.billingPortalAvailable) && (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-hairline bg-panel p-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-medium text-fg">
                  {info.planLabel ?? t('plan.defaultLabel')}
                </h3>
                {info.billingStatus && (
                  <Badge variant={info.billingStatus === 'active' ? 'default' : 'secondary'}>
                    {t(`plan.status.${info.billingStatus}`, { defaultValue: info.billingStatus })}
                  </Badge>
                )}
              </div>
              {info.billingSummary && (
                <p className="text-sm text-fg-secondary">{info.billingSummary}</p>
              )}
              {!info.canManage && info.billingPortalAvailable && (
                <p className="text-xs text-fg-muted">{t('plan.adminOnly')}</p>
              )}
            </div>

            {info.billingPortalAvailable && info.canManage && (
              <Button disabled={opening} onClick={openPortal}>
                {opening ? t('plan.openingPortal') : t('plan.managePlan')}
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </Button>
            )}
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <UsageRow
            label={t('plan.usage.teams')}
            used={info.usage.teams}
            limit={info.limits.teams}
            over={info.overLimit.teams}
          />
          <UsageRow
            label={t('plan.usage.members')}
            used={info.usage.members + info.usage.pendingInvitations}
            limit={info.limits.members}
            over={info.overLimit.members}
            note={
              info.usage.pendingInvitations > 0
                ? t('plan.usage.pendingNote', { count: info.usage.pendingInvitations })
                : t('plan.usage.guestsUnlimited')
            }
          />
          <UsageRow
            label={t('plan.usage.meetings')}
            used={info.usage.meetings}
            limit={info.limits.meetings}
            over={info.overLimit.meetings}
          />
          <UsageRow
            label={t('plan.usage.stories')}
            used={info.usage.stories}
            limit={info.limits.stories}
            over={info.overLimit.stories}
          />
        </div>

        {anyOverLimit && (
          <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-fg-secondary">
            {t('plan.overLimitNote')}
          </p>
        )}

        <ErrorMessage>{error}</ErrorMessage>
      </div>
    </Section>
  );
}
