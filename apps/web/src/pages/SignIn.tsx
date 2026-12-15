import type { SignInMethod } from '@openscrum/shared';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { authClient } from '../auth-client.ts';
import { continueWith, providerName, SignInProviders } from '../components/SignInProviders.tsx';
import { useInstance } from '../instance.ts';
import { isDesktopApp, switchDesktopServer } from '../lib/desktop.ts';
import { AuthPage, Divider, ErrorMessage, Field, Form } from '../ui.tsx';

const linkClass = 'text-brand-text underline underline-offset-4';

export function SignIn() {
  const { t } = useTranslation('auth');
  const instance = useInstance();
  const [params] = useSearchParams();
  // Set when Microsoft or Google sends someone back here without signing them in.
  const provider = params.get('provider');
  // Set when an emailed link brings someone back here.
  const linkFailed = params.has('error') && !provider;
  const passwordReset = params.has('reset');
  // Where to go after signing in. A confirmation link sent from here returns
  // to this page, signed in, which then moves on there.
  const redirect = params.get('redirect');
  const query = redirect ? `?redirect=${encodeURIComponent(redirect)}` : '';
  // Sign-in starts with just the email address. Someone whose organisation
  // has connected their domain goes straight to Microsoft or Google; everyone
  // else moves on to the password, once this is set.
  const [email, setEmail] = useState<string>();
  const providers = instance?.signInProviders ?? [];
  const ssoProviders = instance?.ssoProviders ?? [];
  const hasAnyProvider = providers.length > 0 || ssoProviders.length > 0;
  const passwordSignInEnabled = instance?.passwordSignInEnabled ?? true;

  return (
    <AuthPage
      title={t('signIn.title')}
      description={
        !passwordSignInEnabled
          ? t('signIn.ssoOnlyDescription')
          : passwordReset
            ? t('signIn.descriptionAfterReset')
            : t('signIn.description')
      }
    >
      {linkFailed && <ErrorMessage>{t('signIn.linkFailed')}</ErrorMessage>}
      {provider && (
        <ErrorMessage>
          {providerError(
            params.get('error'),
            providerName(provider, ssoProviders) ?? t('signIn.providerFallback'),
            Boolean(instance?.signUpOpen),
            passwordSignInEnabled,
            t,
          )}
        </ErrorMessage>
      )}
      {!passwordSignInEnabled ? (
        <SignInProviders providers={providers} ssoProviders={ssoProviders} redirect={redirect} />
      ) : email === undefined ? (
        <>
          <Form
            submitLabel={t('continue', { ns: 'common' })}
            action={async (values) => {
              const address = values.email ?? '';
              const { provider } = await api<SignInMethod>('POST', '/api/sign-in/method', {
                email: address,
              }).catch((): SignInMethod => ({ provider: null }));
              // On success the browser leaves for the provider's sign-in page.
              if (provider) return continueWith(provider, { email: address, redirect });
              setEmail(address);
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
          {hasAnyProvider && (
            <>
              <Divider>{t('or', { ns: 'common' })}</Divider>
              <SignInProviders providers={providers} ssoProviders={ssoProviders} redirect={redirect} />
            </>
          )}
        </>
      ) : (
        <Form
          submitLabel={t('signIn.title')}
          action={async ({ password = '' }) => {
            const { error } = await authClient.signIn.email({
              email,
              password,
              // Where the confirmation link goes, if their address is not confirmed yet.
              ...(instance?.sendsEmail && { callbackURL: `/sign-in${query}` }),
            });
            if (error?.code === 'EMAIL_NOT_VERIFIED') {
              return t('signIn.confirmFirst', { email });
            }
            return error?.message;
          }}
        >
          <Field
            label={t('email', { ns: 'common' })}
            name="email"
            type="email"
            autoComplete="username"
            value={email}
            readOnly
            hint={
              <button type="button" className={linkClass} onClick={() => setEmail(undefined)}>
                {t('signIn.useDifferentAddress')}
              </button>
            }
          />
          <Field
            label={t('password', { ns: 'common' })}
            name="password"
            type="password"
            autoComplete="current-password"
            autoFocus
            required
            hint={
              instance?.sendsEmail && (
                <Link className={linkClass} to="/forgot-password">
                  {t('signIn.forgotPassword')}
                </Link>
              )
            }
          />
        </Form>
      )}
      {instance?.signUpOpen && passwordSignInEnabled && (
        <p className="text-sm text-muted-foreground">
          <Trans
            t={t}
            i18nKey="signIn.newHere"
            components={{ a: <Link className={linkClass} to={`/sign-up${query}`} /> }}
          />
        </p>
      )}
      {isDesktopApp() && (
        <p className="text-sm text-muted-foreground">
          {t('desktop.connectedTo', { host: window.location.host })}{' '}
          <button
            type="button"
            className={linkClass}
            onClick={() => void switchDesktopServer()}
          >
            {t('desktop.switchServer')}
          </button>
        </p>
      )}
    </AuthPage>
  );
}

/** Why signing in with a provider brought someone back here. */
function providerError(
  code: string | null,
  provider: string,
  signUpOpen: boolean,
  passwordSignInEnabled: boolean,
  t: ReturnType<typeof useTranslation<'auth'>>['t'],
) {
  switch (code) {
    case 'access_denied':
      return t('signIn.providerErrors.cancelled', { provider });
    case 'signup_disabled':
      return signUpOpen
        ? t('signIn.providerErrors.signUpOpen', { provider })
        : t('signIn.providerErrors.signUpClosed', { provider });
    case 'account_not_linked':
      return passwordSignInEnabled
        ? t('signIn.providerErrors.notLinked')
        : t('signIn.providerErrors.notLinkedSsoOnly');
    case 'email_not_verified':
      return t('signIn.providerErrors.emailNotVerified');
    case 'domain_not_allowed':
      return t('signIn.providerErrors.domainNotAllowed', { provider });
    default:
      return passwordSignInEnabled
        ? t('signIn.providerErrors.other', { provider })
        : t('signIn.providerErrors.otherSsoOnly', { provider });
  }
}
