import {
  summaryPublisherNames,
  type NotionConnectionView,
  type PublisherOAuthOutcome,
} from '@openscrum/shared';
import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api, errorMessage } from '../api.ts';
import {
  isDesktopApp,
  openOAuthInSystemBrowser,
  returnToDesktopAppIfRequested,
} from '../lib/desktop.ts';
import { ConfirmButton, ErrorMessage, Field, Form, Section } from '../ui.tsx';

/**
 * Summary publishing connections outside the issue trackers (currently Notion).
 * Owners and admins can connect or disconnect Notion via OAuth or an internal
 * integration token; other members only see the section if Notion is connected.
 */
export function PublishingConnections({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation('settings');
  const [notion, setNotion] = useState<NotionConnectionView>();
  const [error, setError] = useState<string>();
  const [oauthPending, setOauthPending] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [params, setParams] = useSearchParams();
  const [returned] = useState(() => ({
    outcome: params.get('publisher') as PublisherOAuthOutcome | null,
    provider: params.get('provider'),
  }));

  const load = () =>
    api<NotionConnectionView>('GET', '/api/publishers/notion').then(
      (result) => {
        setLoadFailed(false);
        setNotion(result);
      },
      () => setLoadFailed(true),
    );

  useEffect(() => {
    load();
    if (params.has('publisher')) {
      if (returnToDesktopAppIfRequested(`${window.location.pathname}${window.location.search}`)) {
        return;
      }
      setParams({}, { replace: true });
    }
    if (canManage && params.get('desktop_publisher') === 'notion' && !isDesktopApp()) {
      setParams({}, { replace: true });
      void api<{ url: string }>('POST', '/api/publishers/notion/oauth').then(
        ({ url }) => window.location.assign(url),
        (failure: Error) => setError(failure.message),
      );
    }
  }, [canManage]);

  if (loadFailed) {
    return (
      <Section title={t('publishing.title')}>
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {t('publishing.loadFailed')}
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setLoadFailed(false);
                load();
              }}
            >
              {t('home.tryAgain', { ns: 'planning' })}
            </Button>
          </AlertDescription>
        </Alert>
      </Section>
    );
  }

  if (!notion) return null;
  if (!canManage && !notion.connected) return null;

  const name = summaryPublisherNames.notion;

  const disconnect = async () => {
    setError(await errorMessage(api('DELETE', '/api/publishers/notion')));
    await load();
  };

  const startOAuth = async () => {
    setOauthPending(true);
    setError(undefined);
    try {
      if (isDesktopApp()) {
        const opened = await openOAuthInSystemBrowser('/settings?desktop_publisher=notion');
        if (opened) {
          setOauthPending(false);
          return;
        }
      }
      const { url } = await api<{ url: string }>('POST', '/api/publishers/notion/oauth');
      window.location.assign(url);
    } catch (failure) {
      setError((failure as Error).message);
      setOauthPending(false);
    }
  };

  return (
    <Section
      title={t('publishing.title')}
      description={canManage ? t('publishing.descriptionManage') : t('publishing.descriptionMember')}
    >
      <div className="space-y-4">
        <ErrorMessage>{error}</ErrorMessage>
        {canManage && returned.outcome && returned.provider === 'notion' && (
          <NotionOutcomeMessage outcome={returned.outcome} />
        )}
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>{name}</CardTitle>
              <CardDescription>
                {notion.connected && notion.label
                  ? t('connectedTo', { label: notion.label })
                  : t('notConnected')}
              </CardDescription>
              <CardAction>
                <Badge variant={notion.connected ? 'default' : 'secondary'}>
                  {notion.connected ? t('connected') : t('off')}
                </Badge>
              </CardAction>
            </CardHeader>
            {canManage && (
              <CardContent>
                {notion.connected ? (
                  <div className="space-y-4">
                    <p className="text-sm text-muted-foreground">{t('publishing.notionConnectedHint')}</p>
                    <ConfirmButton
                      tone="destructive"
                      variant="outline"
                      title={t('publishing.disconnectTitle', { name })}
                      description={t('publishing.disconnectDescription')}
                      confirmLabel={t('disconnect')}
                      onConfirm={disconnect}
                    >
                      {t('disconnect')}
                    </ConfirmButton>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {notion.oauthAvailable && (
                      <>
                        <Button type="button" disabled={oauthPending} onClick={startOAuth}>
                          {t('publishing.connectWith', { name })}
                        </Button>
                        <p className="text-sm text-muted-foreground">{t('publishing.pasteInstead')}</p>
                      </>
                    )}
                    <Form
                      submitLabel={t('publishing.connect', { name })}
                      action={async (details) => {
                        const failure = await errorMessage(api('PUT', '/api/publishers/notion', details));
                        if (!failure) await load();
                        return failure;
                      }}
                    >
                      <Field
                        label={t('publishing.notionToken')}
                        name="token"
                        type="password"
                        autoComplete="off"
                        required
                        hint={
                          <Trans
                            t={t}
                            i18nKey="publishing.notionTokenHint"
                            components={{
                              a: (
                                <a
                                  className="text-brand-text underline underline-offset-4"
                                  href="https://www.notion.so/profile/integrations"
                                  target="_blank"
                                  rel="noreferrer"
                                />
                              ),
                            }}
                          />
                        }
                      />
                    </Form>
                  </div>
                )}
              </CardContent>
            )}
          </Card>
        </div>
      </div>
    </Section>
  );
}

function NotionOutcomeMessage({ outcome }: { outcome: PublisherOAuthOutcome }) {
  const { t } = useTranslation('settings');
  const name = summaryPublisherNames.notion;
  if (outcome === 'connected') {
    return (
      <Alert>
        <AlertDescription>{t('publishing.outcome.connected', { name })}</AlertDescription>
      </Alert>
    );
  }
  const reasons: Partial<Record<PublisherOAuthOutcome, string>> = {
    cancelled: t('publishing.outcome.cancelled', { name }),
    not_admin: t('publishing.outcome.notAdmin', { name }),
  };
  return <ErrorMessage>{reasons[outcome] ?? t('publishing.outcome.failed', { name })}</ErrorMessage>;
}
