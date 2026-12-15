import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { authClient } from '../auth-client.ts';
import { continueWith } from '../components/SignInProviders.tsx';
import { markDesktopReturn } from '../lib/desktop.ts';
import { AuthPage, Button, ErrorMessage } from '../ui.tsx';

/** Safe local path validator (leading `/` and not `//`). */
function safeLocalPath(value: string | null): string {
  return value && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

/**
 * System-browser entry point opened by the Tauri desktop app for Microsoft,
 * Google or OIDC SSO sign-in. Starts the provider flow with `callbackURL`
 * pointing at `/api/desktop/authorize`, which redirects back into the desktop
 * app through `openscrum://auth/callback`.
 */
export function DesktopSignIn() {
  const { t } = useTranslation('auth');
  const [params] = useSearchParams();
  const { data: session, isPending } = authClient.useSession();
  const [error, setError] = useState<string>();
  const [callbackUrl, setCallbackUrl] = useState<string>();
  const startedRef = useRef(false);

  const provider = params.get('provider');
  const signUp = params.get('signUp') === '1';
  const email = params.get('email') ?? undefined;
  const redirect = safeLocalPath(params.get('redirect'));

  useEffect(() => {
    if (startedRef.current) return;
    if (provider) {
      startedRef.current = true;
      const authorizePath =
        redirect !== '/'
          ? `/api/desktop/authorize?${new URLSearchParams({ redirect })}`
          : '/api/desktop/authorize';
      void continueWith(provider, {
        signUp,
        email,
        redirect,
        back: authorizePath,
      }).then((failure) => {
        if (failure) setError(failure);
      });
      return;
    }

    if (isPending) return;
    startedRef.current = true;
    if (!session) {
      const authorizePath =
        redirect !== '/'
          ? `/api/desktop/authorize?${new URLSearchParams({ redirect })}`
          : '/api/desktop/authorize';
      window.location.assign(`/sign-in?${new URLSearchParams({ redirect: authorizePath })}`);
      return;
    }

    void api<{ callbackUrl: string }>('POST', '/api/desktop/authorize', { redirect }).then(
      ({ callbackUrl: url }) => {
        setCallbackUrl(url);
        window.location.assign(url);
      },
      (failure: Error) => setError(failure.message),
    );
  }, [provider, signUp, email, redirect, session, isPending]);

  return (
    <AuthPage title={t('desktop.signInTitle')} description={t('desktop.signInDescription')}>
      <ErrorMessage>{error}</ErrorMessage>
      {callbackUrl && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t('desktop.openAppHint')}</p>
          <Button asChild>
            <a href={callbackUrl}>{t('desktop.openAppButton')}</a>
          </Button>
        </div>
      )}
    </AuthPage>
  );
}

/**
 * Desktop-webview callback route navigated to by Tauri when it receives an
 * `openscrum://auth/callback?code=...` deep link. Exchanges the single-use code
 * for a real Better Auth session cookie and opens the app.
 */
export function DesktopCallback() {
  const { t } = useTranslation('auth');
  const [params] = useSearchParams();
  const [error, setError] = useState<string>();
  const startedRef = useRef(false);

  const code = params.get('code');
  const redirect = safeLocalPath(params.get('redirect'));

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    if (!code) {
      setError(t('desktop.invalidCode'));
      return;
    }

    // Remove the one-time code from the address bar immediately.
    window.history.replaceState({}, '', '/desktop/callback');

    void api('POST', '/api/desktop/exchange', { code }).then(
      () => {
        window.location.assign(redirect);
      },
      () => {
        setError(t('desktop.invalidCode'));
      },
    );
  }, [code, redirect, t]);

  return (
    <AuthPage title={t('desktop.callbackTitle')} description={t('desktop.callbackDescription')}>
      {error && (
        <div className="space-y-4">
          <ErrorMessage>{error}</ErrorMessage>
          <Button asChild variant="outline">
            <Link to="/sign-in">{t('forgotPassword.backToSignIn')}</Link>
          </Button>
        </div>
      )}
    </AuthPage>
  );
}

/**
 * System-browser handoff route used when the desktop app opens a tracker,
 * publisher or directory OAuth flow in the system browser. Signs the browser
 * in using the single-use code, marks the tab to return to the desktop app
 * once OAuth completes, and continues to `next`.
 */
export function DesktopHandoff() {
  const { t } = useTranslation('auth');
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  const startedRef = useRef(false);

  const code = params.get('code');
  const next = safeLocalPath(params.get('next'));

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    if (!code) {
      setError(t('desktop.invalidCode'));
      return;
    }

    window.history.replaceState({}, '', '/desktop/handoff');

    void api('POST', '/api/desktop/exchange', { code }).then(
      () => {
        markDesktopReturn();
        window.location.assign(next);
      },
      () => {
        setError(t('desktop.invalidCode'));
      },
    );
  }, [code, next, navigate, t]);

  return (
    <AuthPage title={t('desktop.handoffTitle')} description={t('desktop.handoffDescription')}>
      {error && (
        <div className="space-y-4">
          <ErrorMessage>{error}</ErrorMessage>
          <Button asChild variant="outline">
            <Link to="/sign-in">{t('forgotPassword.backToSignIn')}</Link>
          </Button>
        </div>
      )}
    </AuthPage>
  );
}
