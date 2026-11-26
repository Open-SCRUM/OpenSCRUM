import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { authClient } from '../auth-client.ts';
import { useInstance } from '../instance.ts';
import { AuthPage, Form, NewPasswordField, newPasswordError } from '../ui.tsx';

/**
 * Where a reset link lands, with a `token` or, if it is not valid, an `error`:
 * one that was emailed, or one an instance administrator or the server's
 * command line made to pass on by hand.
 */
export function ResetPassword() {
  const { t } = useTranslation('auth');
  const navigate = useNavigate();
  const token = useSearchParams()[0].get('token');
  const instance = useInstance();

  if (!token) {
    return (
      <AuthPage
        title={t('resetPassword.invalidTitle')}
        description={t('resetPassword.invalidDescription')}
      >
        {/* Without email, a new link can only come from an administrator. */}
        {instance?.sendsEmail === false ? (
          <p className="text-sm text-muted-foreground">{t('resetPassword.askForNewLink')}</p>
        ) : (
          <Link className="text-brand-text underline underline-offset-4" to="/forgot-password">
            {t('resetPassword.getNewLink')}
          </Link>
        )}
      </AuthPage>
    );
  }

  return (
    <AuthPage title={t('resetPassword.title')} description={t('resetPassword.description')}>
      <Form
        submitLabel={t('resetPassword.submit')}
        action={async ({ password = '' }) => {
          const { error } = await authClient.resetPassword({ newPassword: password, token });
          if (error) return newPasswordError(error);
          navigate('/sign-in?reset=done', { replace: true });
        }}
      >
        <NewPasswordField label={t('resetPassword.newPassword')} />
      </Form>
    </AuthPage>
  );
}
