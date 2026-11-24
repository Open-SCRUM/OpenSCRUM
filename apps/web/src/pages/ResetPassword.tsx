import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { authClient } from '../auth-client.ts';
import { AuthPage, Form, NewPasswordField } from '../ui.tsx';

/** Where the emailed reset link lands, with a `token` or, if it is not valid, an `error`. */
export function ResetPassword() {
  const { t } = useTranslation('auth');
  const navigate = useNavigate();
  const token = useSearchParams()[0].get('token');

  if (!token) {
    return (
      <AuthPage
        title={t('resetPassword.invalidTitle')}
        description={t('resetPassword.invalidDescription')}
      >
        <Link className="text-brand-text underline underline-offset-4" to="/forgot-password">
          {t('resetPassword.getNewLink')}
        </Link>
      </AuthPage>
    );
  }

  return (
    <AuthPage title={t('resetPassword.title')} description={t('resetPassword.description')}>
      <Form
        submitLabel={t('resetPassword.submit')}
        action={async ({ password = '' }) => {
          const { error } = await authClient.resetPassword({ newPassword: password, token });
          if (error) return error.message;
          navigate('/sign-in?reset=done', { replace: true });
        }}
      >
        <NewPasswordField label={t('resetPassword.newPassword')} />
      </Form>
    </AuthPage>
  );
}
