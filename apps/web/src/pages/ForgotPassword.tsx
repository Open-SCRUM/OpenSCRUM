import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { authClient } from '../auth-client.ts';
import { AuthPage, Field, Form } from '../ui.tsx';

const linkClass = 'text-brand-text underline underline-offset-4';

/** Asks for a link to choose a new password. */
export function ForgotPassword() {
  const { t } = useTranslation('auth');
  const [sentTo, setSentTo] = useState<string>();

  const backToSignIn = (
    <p className="text-sm text-muted-foreground">
      <Link className={linkClass} to="/sign-in">
        {t('forgotPassword.backToSignIn')}
      </Link>
    </p>
  );

  if (sentTo) {
    return (
      <AuthPage
        title={t('checkYourEmail.title')}
        description={t('forgotPassword.sentDescription', { address: sentTo })}
      >
        {backToSignIn}
      </AuthPage>
    );
  }

  return (
    <AuthPage title={t('forgotPassword.title')} description={t('forgotPassword.description')}>
      <Form
        submitLabel={t('forgotPassword.submit')}
        action={async ({ email = '' }) => {
          const { error } = await authClient.requestPasswordReset({
            email,
            redirectTo: '/reset-password',
          });
          if (error) return error.message;
          setSentTo(email);
        }}
      >
        <Field
          label={t('email', { ns: 'common' })}
          name="email"
          type="email"
          autoComplete="email"
          required
        />
      </Form>
      {backToSignIn}
    </AuthPage>
  );
}
