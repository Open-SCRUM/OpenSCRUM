import { signInProviderNames, type SignInProvider, type SsoProvider } from '@openscrum/shared';
import { KeyRound } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { authClient } from '../auth-client.ts';
import { buildDesktopSignInUrl, isDesktopApp, openExternalInBrowser } from '../lib/desktop.ts';

/** What a provider is called, or undefined for one this app does not know. */
export const providerName = (
  provider: string | null,
  ssoProviders: readonly SsoProvider[] = [],
): string | undefined =>
  signInProviderNames[provider as SignInProvider] ??
  ssoProviders.find((entry) => entry.id === provider)?.name;

/**
 * Sends the browser to Microsoft, Google or a custom SSO provider to sign in.
 * `signUp` lets the provider create an account for an address that has none;
 * `email` fills in the address there. Afterwards the provider sends people to
 * `back`, signed in, or to the sign-in page to explain what went wrong.
 * `redirect` is where the sign-in page moves on to. Resolves only if it could
 * not get started.
 */
export async function continueWith(
  provider: SignInProvider | (string & {}),
  {
    signUp = false,
    email,
    redirect,
    back,
  }: { signUp?: boolean; email?: string; redirect: string | null; back?: string },
) {
  // In the desktop app, SSO providers (Microsoft, Google, OIDC) must run in the
  // system browser and return through an `openscrum://` deep link.
  if (isDesktopApp() && !back) {
    const opened = await openExternalInBrowser(
      buildDesktopSignInUrl(window.location.origin, { provider, signUp, email, redirect }),
    );
    if (opened) return undefined;
  }
  const signIn = (params: Record<string, string>) =>
    `/sign-in?${new URLSearchParams({ ...(redirect && { redirect }), ...params })}`;
  const { error } = await authClient.signIn.social({
    provider,
    callbackURL: back ?? signIn({}),
    errorCallbackURL: signIn({ provider }),
    requestSignUp: signUp,
    ...(email && { loginHint: email }),
  });
  return error?.message ?? undefined;
}

/**
 * "Continue with …" buttons for the built-in (Microsoft, Google) and custom
 * single sign-on (OIDC, and SAML in future) providers this instance offers.
 */
export function SignInProviders({
  providers,
  ssoProviders = [],
  signUp = false,
  email,
  redirect,
  back,
}: {
  providers: SignInProvider[];
  ssoProviders?: SsoProvider[];
  signUp?: boolean;
  email?: string;
  redirect: string | null;
  back?: string;
}) {
  const [pending, setPending] = useState(false);
  if (providers.length === 0 && ssoProviders.length === 0) return null;

  const start = async (provider: string) => {
    setPending(true);
    // On success the browser leaves for the provider's sign-in page.
    if (await continueWith(provider, { signUp, email, redirect, back })) setPending(false);
  };

  return (
    <div className="grid gap-2">
      {ssoProviders.map((sso) => (
        <SsoProviderButton
          key={sso.id}
          name={sso.name}
          disabled={pending}
          onClick={() => start(sso.id)}
        />
      ))}
      {providers.map((provider) => (
        <ProviderButton
          key={provider}
          provider={provider}
          disabled={pending}
          onClick={() => start(provider)}
        />
      ))}
    </div>
  );
}

/** A "Continue with <SSO>" button for a generic OIDC (or future SAML) provider. */
export function SsoProviderButton({
  name,
  ...props
}: { name: string } & Omit<ComponentProps<typeof Button>, 'children'>) {
  const { t } = useTranslation('auth');
  return (
    <Button variant="outline" size="lg" {...props}>
      <KeyRound aria-hidden />
      {t('continueWith', { provider: name })}
    </Button>
  );
}

/** A "Continue with Microsoft" or "Continue with Google" button. */
export function ProviderButton({
  provider,
  ...props
}: { provider: SignInProvider } & Omit<ComponentProps<typeof Button>, 'children'>) {
  const { t } = useTranslation('auth');
  return (
    <Button variant="outline" size="lg" {...props}>
      {provider === 'microsoft' ? <MicrosoftLogo /> : <GoogleLogo />}
      {t('continueWith', { provider: signInProviderNames[provider] })}
    </Button>
  );
}

function MicrosoftLogo() {
  return (
    <svg viewBox="0 0 21 21" aria-hidden>
      <path fill="#f25022" d="M1 1h9v9H1z" />
      <path fill="#7fba00" d="M11 1h9v9h-9z" />
      <path fill="#00a4ef" d="M1 11h9v9H1z" />
      <path fill="#ffb900" d="M11 11h9v9h-9z" />
    </svg>
  );
}

function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden>
      <path
        fill="#ea4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285f4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#fbbc05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34a853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}
