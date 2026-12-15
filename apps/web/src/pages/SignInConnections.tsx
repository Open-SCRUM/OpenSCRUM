import {
  signInDirectoryNames,
  signInProviderNames,
  type SignInConnection,
  type SignInProvider,
} from '@openscrum/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { api } from '../api.ts';
import { useInstance } from '../instance.ts';
import {
  isDesktopApp,
  openOAuthInSystemBrowser,
  returnToDesktopAppIfRequested,
} from '../lib/desktop.ts';
import { ConfirmButton, ErrorMessage, Section } from '../ui.tsx';

/**
 * Connecting the organisation's Microsoft Entra tenant or Google Workspace,
 * so that everyone at its domains signs in with it. Only shown to owners and
 * admins, and only for the providers this instance offers.
 */
export function SignInConnections() {
  const { t } = useTranslation('settings');
  const providers = useInstance()?.signInProviders ?? [];
  const [connections, setConnections] = useState<SignInConnection[]>();
  const [error, setError] = useState<string>();
  const [params, setParams] = useSearchParams();
  // Set when the provider sends an admin back here after connecting.
  const [outcome] = useState(() => ({
    result: params.get('connection'),
    provider: params.get('provider') as SignInProvider | null,
    domain: params.get('domain'),
  }));

  const load = () =>
    api<SignInConnection[]>('GET', '/api/sign-in-connections').then(setConnections, () =>
      setConnections([]),
    );
  useEffect(() => {
    load();
    if (params.has('connection')) {
      if (returnToDesktopAppIfRequested(`${window.location.pathname}${window.location.search}`)) {
        return;
      }
      // Only say how connecting went once, not again after a reload.
      setParams({}, { replace: true });
    }
    const desktopDirectory = params.get('desktop_directory') as SignInProvider | null;
    if (desktopDirectory && providers.includes(desktopDirectory) && !isDesktopApp()) {
      setParams({}, { replace: true });
      void api<{ url: string }>('POST', `/api/sign-in-connections/${desktopDirectory}`).then(
        ({ url }) => window.location.assign(url),
        (failure: Error) => setError(failure.message),
      );
    }
  }, []);

  if (!connections || providers.length === 0) return null;

  const connect = async (provider: SignInProvider) => {
    setError(undefined);
    try {
      if (isDesktopApp()) {
        const opened = await openOAuthInSystemBrowser(
          `/settings?${new URLSearchParams({ desktop_directory: provider })}`,
        );
        if (opened) return;
      }
      const { url } = await api<{ url: string }>('POST', `/api/sign-in-connections/${provider}`);
      window.location.assign(url);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  const disconnect = async (provider: SignInProvider) => {
    try {
      await api('DELETE', `/api/sign-in-connections/${provider}`);
    } catch (failure) {
      setError((failure as Error).message);
    }
    await load();
  };

  const message = outcome.result && outcome.provider && (
    <OutcomeMessage
      result={outcome.result}
      provider={outcome.provider}
      domain={outcome.domain}
      connection={connections.find((entry) => entry.provider === outcome.provider)}
    />
  );

  return (
    <Section
      title={t('signIn.title')}
      description={t('signIn.description')}
    >
      <div className="space-y-4">
        {message}
        <ErrorMessage>{error}</ErrorMessage>
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {providers.map((provider) => {
            const name = signInDirectoryNames[provider];
            const connection = connections.find((entry) => entry.provider === provider);
            return (
              <Card key={provider}>
                <CardHeader>
                  <CardTitle>{name}</CardTitle>
                  <CardDescription>
                    {connection ? t('connectedTo', { label: connection.label }) : t('notConnected')}
                  </CardDescription>
                  <CardAction>
                    <Badge variant={connection ? 'default' : 'secondary'}>
                      {connection ? t('connected') : t('off')}
                    </Badge>
                  </CardAction>
                </CardHeader>
                <CardContent className="space-y-4">
                  {connection ? (
                    <>
                      <div className="space-y-1.5">
                        <p className="text-sm font-medium">
                          {t('signIn.signsInWith', { provider: signInProviderNames[provider] })}
                        </p>
                        <ul className="text-sm text-muted-foreground">
                          {connection.domains.map((domain) => (
                            <li key={domain}>{domain}</li>
                          ))}
                        </ul>
                      </div>
                      <ConfirmButton
                        tone="destructive"
                        variant="outline"
                        title={t('signIn.disconnectTitle', { name })}
                        description={t('signIn.disconnectDescription')}
                        confirmLabel={t('disconnect')}
                        onConfirm={() => disconnect(provider)}
                      >
                        {t('disconnect')}
                      </ConfirmButton>
                    </>
                  ) : (
                    <>
                      <p className="text-sm text-muted-foreground">
                        {t('signIn.connectNote', { provider: signInProviderNames[provider], name })}
                      </p>
                      <Button onClick={() => connect(provider)}>{t('signIn.connect', { name })}</Button>
                    </>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>
    </Section>
  );
}

/** How connecting went, after the provider sends an admin back here. */
function OutcomeMessage({
  result,
  provider,
  domain,
  connection,
}: {
  result: string;
  provider: SignInProvider;
  domain: string | null;
  connection?: SignInConnection;
}) {
  const { t } = useTranslation('settings');
  const name = signInDirectoryNames[provider];
  if (result === 'connected') {
    return (
      <Alert>
        <AlertDescription>
          {connection
            ? t('signIn.outcome.connectedDomains', {
                name,
                domains: connection.domains.join(', '),
                provider: signInProviderNames[provider],
              })
            : t('signIn.outcome.connected', { name })}
        </AlertDescription>
      </Alert>
    );
  }
  const reasons: Record<string, string> = {
    cancelled: t('signIn.outcome.cancelled', { name }),
    not_admin: t('signIn.outcome.notAdmin', { name, provider: signInProviderNames[provider] }),
    no_domains: t('signIn.outcome.noDomains', { name }),
    tenant_taken: t('signIn.outcome.tenantTaken', { name }),
    domain_taken: domain
      ? t('signIn.outcome.domainTaken', { name, domain })
      : t('signIn.outcome.aDomainTaken', { name }),
  };
  return <ErrorMessage>{reasons[result] ?? t('signIn.outcome.failed', { name })}</ErrorMessage>;
}
