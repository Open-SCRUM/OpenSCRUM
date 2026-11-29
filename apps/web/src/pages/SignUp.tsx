import { Trans, useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { authClient } from '../auth-client.ts';
import { SignInProviders } from '../components/SignInProviders.tsx';
import { currentLocale } from '../i18n/index.ts';
import { useInstance } from '../instance.ts';
import { AuthPage, Divider, Field, Form, NewPasswordField, newPasswordError } from '../ui.tsx';

const linkClass = 'text-brand-text underline underline-offset-4';

export function SignUp() {
  const { t } = useTranslation('auth');
  const instance = useInstance();
  const navigate = useNavigate();
  const redirect = useSearchParams()[0].get('redirect');
  const query = redirect ? `?redirect=${encodeURIComponent(redirect)}` : '';
  if (!instance) return null;

  const signInLink = (
    <p className="text-sm text-muted-foreground">
      <Trans
        t={t}
        i18nKey="signUp.alreadyHaveAccount"
        components={{ a: <Link className={linkClass} to={`/sign-in${query}`} /> }}
      />
    </p>
  );

  if (!instance.signUpOpen) {
    return (
      <AuthPage title={t('signUp.closedTitle')} description={t('signUp.closedDescription')}>
        {signInLink}
      </AuthPage>
    );
  }

  const ssoProviders = instance.ssoProviders ?? [];
  const hasAnyProvider = instance.signInProviders.length > 0 || ssoProviders.length > 0;
  const passwordSignInEnabled = instance.passwordSignInEnabled ?? true;

  return (
    <AuthPage title={t('signUp.title')} description={t('signUp.description')}>
      {hasAnyProvider && (
        <>
          <SignInProviders
            providers={instance.signInProviders}
            ssoProviders={ssoProviders}
            signUp
            redirect={redirect}
          />
          {passwordSignInEnabled && <Divider>{t('signUp.withPassword')}</Divider>}
        </>
      )}
      {passwordSignInEnabled && (
        <Form
          submitLabel={t('signUp.submit')}
          action={async ({ name = '', email = '', password = '' }) => {
            const { data, error } = await authClient.signUp.email({
              name,
              email,
              password,
              // The emails to this account are written in the language this page is in.
              locale: currentLocale(),
              callbackURL: `/sign-in${query}`,
            });
            if (error) return newPasswordError(error);
            // Without a session, the address has to be confirmed first.
            if (!data.token) await checkYourEmail(navigate, email, `/sign-in${query}`);
          }}
        >
          <Field label={t('name', { ns: 'common' })} name="name" autoComplete="name" required />
          <Field
            label={t('email', { ns: 'common' })}
            name="email"
            type="email"
            autoComplete="email"
            required
          />
          <NewPasswordField label={t('password', { ns: 'common' })} />
        </Form>
      )}
      {/* Covers every way of creating an account on this page, Microsoft, Google and SSO included. */}
      <AgreeToTerms />
      {signInLink}
    </AuthPage>
  );
}

type Sent = { address: string; signIn: string };

/**
 * Moves on to the page saying a confirmation link was sent to `address`.
 * `signIn` is the sign-in page to offer for getting a new link.
 */
/**
 * "By creating an account you agree to the Terms and the Privacy policy", on
 * every page where an account can be made, when the instance links them (a
 * hosted service does; a self-hosted install usually leaves them out).
 */
export function AgreeToTerms() {
  const { t } = useTranslation('auth');
  const instance = useInstance();
  if (!instance?.termsUrl || !instance.privacyUrl) return null;
  return (
    <p className="text-sm text-muted-foreground">
      <Trans
        t={t}
        i18nKey="signUp.agreeToTerms"
        components={{
          terms: <a className={linkClass} href={instance.termsUrl} target="_blank" rel="noreferrer" />,
          privacy: <a className={linkClass} href={instance.privacyUrl} target="_blank" rel="noreferrer" />,
        }}
      />
    </p>
  );
}

export const checkYourEmail = (
  navigate: ReturnType<typeof useNavigate>,
  address: string,
  signIn: string,
) => navigate('/check-your-email', { state: { address, signIn } satisfies Sent });

/** Shown after creating an account that has to confirm its address. */
export function CheckYourEmail() {
  const { t } = useTranslation('auth');
  const sent = useLocation().state as Sent | null;
  if (!sent) return <Navigate to="/sign-in" replace />;
  const { address, signIn } = sent;
  return (
    <AuthPage
      title={t('checkYourEmail.title')}
      description={t('checkYourEmail.description', { address })}
    >
      <p className="text-sm text-muted-foreground">
        <Trans
          t={t}
          i18nKey="checkYourEmail.nothingArrived"
          components={{ a: <Link className={linkClass} to={signIn} /> }}
        />
      </p>
    </AuthPage>
  );
}
