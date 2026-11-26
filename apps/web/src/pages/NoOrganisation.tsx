import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { authClient } from '../auth-client.ts';
import { useInstance } from '../instance.ts';
import { AuthPage, Button, Field, Form } from '../ui.tsx';

/** Shown to someone who is signed in but not yet part of an organisation. */
export function NoOrganisation() {
  const { t } = useTranslation('auth');
  const navigate = useNavigate();
  const instance = useInstance();
  if (!instance) return null;

  const accountLink = (
    <Link className="block text-sm text-muted-foreground underline underline-offset-4" to="/account">
      {t('noOrganisation.accountLink')}
    </Link>
  );

  if (!instance.organisationCreationOpen) {
    return (
      <AuthPage
        title={t('noOrganisation.closedTitle')}
        description={t('noOrganisation.closedDescription')}
      >
        <Button variant="outline" onClick={() => authClient.signOut()}>
          {t('signOut', { ns: 'common' })}
        </Button>
        {accountLink}
      </AuthPage>
    );
  }

  return (
    <AuthPage title={t('noOrganisation.title')} description={t('noOrganisation.description')}>
      <Form
        submitLabel={t('noOrganisation.submit')}
        action={async ({ name = '' }) => {
          // Slugs are not shown anywhere yet; the suffix just keeps them unique.
          const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
          const slug = `${base}-${crypto.randomUUID().slice(0, 8)}`;
          const { error } = await authClient.organization.create({ name, slug });
          if (error) return error.message;
          // On to inviting people, which the description promises comes next.
          navigate('/welcome', { replace: true });
        }}
      >
        <Field label={t('noOrganisation.name')} name="name" required />
      </Form>
      {accountLink}
    </AuthPage>
  );
}
