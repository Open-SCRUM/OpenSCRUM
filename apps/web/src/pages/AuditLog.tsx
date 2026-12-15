import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AuditLogViewer } from '../components/AuditLogViewer.tsx';
import { useOrganisation } from '../organisation.ts';
import { ErrorMessage, PageHeader, Section } from '../ui.tsx';

/** The Audit log section shown inside Organisation Settings for owners and admins. */
export function OrganisationAuditLog() {
  const { t } = useTranslation('settings');
  return (
    <Section title={t('auditLog.title')} description={t('auditLog.description')}>
      <AuditLogViewer scope="organisation" />
    </Section>
  );
}

/** Standalone Audit log page under Organisation Settings (`/settings/audit-log`). */
export function AuditLogPage() {
  const { t } = useTranslation('settings');
  const { organisation, canManage } = useOrganisation();

  return (
    <>
      <PageHeader
        title={t('auditLog.title')}
        description={t('auditLog.pageDescription', { name: organisation.name })}
      >
        <Link className="text-sm text-brand-text underline underline-offset-4" to="/settings#audit-log">
          {t('auditLog.backToSettings')}
        </Link>
      </PageHeader>
      {canManage ? (
        <AuditLogViewer scope="organisation" />
      ) : (
        <ErrorMessage>{t('auditLog.forbidden')}</ErrorMessage>
      )}
    </>
  );
}
