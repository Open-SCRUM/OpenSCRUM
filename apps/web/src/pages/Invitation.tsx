import type { SignInMethod, SignInProvider } from '@openscrum/shared';
import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api.ts';
import { authClient } from '../auth-client.ts';
import { continueWith, ProviderButton, SignInProviders } from '../components/SignInProviders.tsx';
import { currentLocale } from '../i18n/index.ts';
import { useInstance } from '../instance.ts';
import { AgreeToTerms, checkYourEmail } from './SignUp.tsx';
import { AuthPage, Button, Divider, ErrorMessage, Field, Form, NewPasswordField, newPasswordError } from '../ui.tsx';

type InvitationDetails = {
  email: string;
  organisationName: string;
  /** Set when the address is at a domain whose people sign in with this provider. */
  provider: SignInProvider | null;
};

const linkClass = 'text-brand-text underline underline-offset-4';

/** The page an invitation link opens. */
export function Invitation() {
  const { t } = useTranslation('auth');
  const id = useParams().id!;
  const navigate = useNavigate();
  const instance = useInstance();
  const { data: session } = authClient.useSession();
  // undefined while loading, null if the invitation is not valid.
  const [invitation, setInvitation] = useState<InvitationDetails | null>();
  // Brings them back here, signed in, from the confirmation link.
  const signIn = `/sign-in?redirect=${encodeURIComponent(`/invitations/${id}`)}`;

  useEffect(() => {
    fetch(`/api/invitations/${encodeURIComponent(id)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then(async (details: Omit<InvitationDetails, 'provider'> | null) => {
        if (!details) return setInvitation(null);
        const { provider } = await api<SignInMethod>('POST', '/api/sign-in/method', {
          email: details.email,
        }).catch((): SignInMethod => ({ provider: null }));
        setInvitation({ ...details, provider });
      });
  }, [id]);

  const accept = async () => {
    const { error } = await authClient.organization.acceptInvitation({ invitationId: id });
    if (error) return error.message;
    navigate('/');
  };

  if (invitation === undefined) return null;

  if (invitation === null) {
    return (
      <AuthPage
        title={t('invitation.invalidTitle')}
        description={t('invitation.invalidDescription')}
      >
        <Link className={linkClass} to="/">
          {t('goToApp')}
        </Link>
      </AuthPage>
    );
  }

  const title = t('invitation.title', { organisation: invitation.organisationName });

  if (!session && invitation.provider) {
    return (
      <AuthPage title={title} description={t('invitation.createToAccept')}>
        <ProviderSignUp provider={invitation.provider} email={invitation.email} back={`/invitations/${id}`} />
      </AuthPage>
    );
  }

  if (!session) {
    const passwordSignInEnabled = instance?.passwordSignInEnabled ?? true;
    const ssoProviders = instance?.ssoProviders ?? [];
    const back = `/invitations/${id}`;
    return (
      <AuthPage title={title} description={t('invitation.createToAccept')}>
        {!passwordSignInEnabled ? (
          <>
            <Field label={t('email', { ns: 'common' })} type="email" value={invitation.email} readOnly />
            <SignInProviders
              providers={instance?.signInProviders ?? []}
              ssoProviders={ssoProviders}
              signUp
              email={invitation.email}
              redirect={back}
              back={back}
            />
          </>
        ) : (
          <>
            {ssoProviders.length > 0 && (
              <>
                <SignInProviders
                  providers={[]}
                  ssoProviders={ssoProviders}
                  signUp
                  email={invitation.email}
                  redirect={back}
                  back={back}
                />
                <Divider>{t('signUp.withPassword')}</Divider>
              </>
            )}
            <Form
              submitLabel={t('invitation.createAndJoin')}
              action={async ({ name = '', password = '' }) => {
                const { data, error } = await authClient.signUp.email({
                  name,
                  email: invitation.email,
                  password,
                  // The emails to this account are written in the language this page is in.
                  locale: currentLocale(),
                  callbackURL: signIn,
                  // Proves to the server that this sign-up was invited.
                  invitationId: id,
                } as Parameters<typeof authClient.signUp.email>[0]);
                if (error) return newPasswordError(error);
                // Without a session, the address has to be confirmed first.
                if (data.token) return accept();
                await checkYourEmail(navigate, invitation.email, signIn);
              }}
            >
              <Field label={t('email', { ns: 'common' })} type="email" value={invitation.email} readOnly />
              <Field label={t('name', { ns: 'common' })} name="name" autoComplete="name" required />
              <NewPasswordField label={t('password', { ns: 'common' })} />
            </Form>
          </>
        )}
        <AgreeToTerms />
        {passwordSignInEnabled && (
          <p className="text-sm text-muted-foreground">
            <Trans
              t={t}
              i18nKey="signUp.alreadyHaveAccount"
              components={{ a: <Link className={linkClass} to={signIn} /> }}
            />
          </p>
        )}
      </AuthPage>
    );
  }

  if (session.user.email.toLowerCase() !== invitation.email.toLowerCase()) {
    return (
      <AuthPage
        title={title}
        description={t('invitation.wrongAccount', {
          invited: invitation.email,
          current: session.user.email,
        })}
      >
        <Button variant="outline" onClick={() => authClient.signOut()}>
          {t('signOut', { ns: 'common' })}
        </Button>
      </AuthPage>
    );
  }

  return (
    <AuthPage
      title={title}
      description={t('invitation.invited', { organisation: invitation.organisationName })}
    >
      <Form submitLabel={t('invitation.accept')} action={accept} />
    </AuthPage>
  );
}

/**
 * Creating an account by signing in with the provider that the invited
 * address's organisation uses. They come back here, signed in, to accept.
 */
function ProviderSignUp({
  provider,
  email,
  back,
}: {
  provider: SignInProvider;
  email: string;
  back: string;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <>
      <Field label={t('email')} type="email" value={email} readOnly />
      <ErrorMessage>{error}</ErrorMessage>
      <ProviderButton
        provider={provider}
        className="w-full"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          // On success the browser leaves for the provider's sign-in page.
          const failure = await continueWith(provider, { signUp: true, email, redirect: back, back });
          setError(failure);
          setPending(false);
        }}
      />
    </>
  );
}
