import {
  signInProviderNames,
  summaryPublisherNames,
  trackerNames,
  type InstanceSettingsView,
  type SignInProvider,
  type TrackerProvider,
} from '@openscrum/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { Button } from '@/components/ui/button';
import { api } from '../../api.ts';
import { ErrorMessage, PageHeader, Section, Sections } from '../../ui.tsx';
import { Webhooks } from '../Webhooks.tsx';
import { PasswordResetLinks } from './PasswordResetLinks.tsx';
import {
  AppSettings,
  AzureDevOpsSettings,
  EmailSection,
  GitHubAppSettings,
  GitLabAppSettings,
  OidcSettings,
  PasswordSignInSettings,
  PublicAddress,
  SlackBotSettings,
  TeamsBotSettings,
} from './sections.tsx';

/**
 * What an instance administrator uses to set up email, sign-in and tracker
 * apps without editing the server's environment, and the instance's webhooks.
 */
export function InstanceSettings() {
  const { t } = useTranslation('instance');
  const [view, setView] = useState<InstanceSettingsView>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    api<InstanceSettingsView>('GET', '/api/instance/settings').then(setView, (failure: Error) =>
      setError(failure.message),
    );
  }, []);

  // The setup wizard's checklist links to a section by its name.
  const { hash } = useLocation();
  useEffect(() => {
    if (view && hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [view, hash]);

  if (error) return <ErrorMessage>{error}</ErrorMessage>;
  if (!view) return null;

  const signIn = (['microsoft', 'google'] as SignInProvider[]).map((provider) => (
    <AppSettings
      key={provider}
      name={signInProviderNames[provider]}
      prefix={provider.toUpperCase() as 'MICROSOFT' | 'GOOGLE'}
      redirects={view.redirectUrls[provider]}
      view={view}
      onSaved={setView}
    />
  ));
  const trackers = (['linear', 'jira'] as TrackerProvider[]).map((provider) => (
    <AppSettings
      key={provider}
      name={trackerNames[provider]}
      prefix={provider.toUpperCase() as 'LINEAR' | 'JIRA'}
      redirects={view.redirectUrls[provider]}
      view={view}
      onSaved={setView}
    />
  ));

  return (
    <>
      <PageHeader
        title={t('settings.title')}
        description={t('settings.description')}
      >
        <Button variant="outline" asChild>
          <Link to="/instance/operator">{t('settings.operatorDashboard')}</Link>
        </Button>
      </PageHeader>
      <Sections>
        <Section
          title={t('settings.email.title')}
          description={t('settings.email.description')}
        >
          {/* Each anchor here lands 1.5rem from the top: the page's
              scroll-padding-top (4.5rem, see index.css) less 3rem. */}
          <div id="email" className="-scroll-mt-12">
            <EmailSection view={view} onSaved={setView} />
          </div>
        </Section>
        <Section
          title={t('settings.signIn.title')}
          description={t('settings.signIn.description')}
        >
          <div id="sign-in" className="-scroll-mt-12 space-y-10">
            {signIn}
            <OidcSettings view={view} onSaved={setView} />
            <PasswordSignInSettings view={view} onSaved={setView} />
          </div>
        </Section>
        <Section
          title={t('settings.trackers.title')}
          description={t('settings.trackers.descriptionAll')}
        >
          <div id="trackers" className="-scroll-mt-12 space-y-10">
            {trackers}
            <GitHubAppSettings view={view} onSaved={setView} />
            <AzureDevOpsSettings view={view} />
            <GitLabAppSettings view={view} onSaved={setView} />
          </div>
        </Section>
        <Section
          title={t('settings.publishing.title')}
          description={t('settings.publishing.description')}
        >
          <div id="publishing" className="-scroll-mt-12 space-y-10">
            <AppSettings
              name={summaryPublisherNames.notion}
              prefix="NOTION"
              redirects={view.redirectUrls.notion}
              view={view}
              onSaved={setView}
            />
          </div>
        </Section>
        <Section
          title={t('settings.chatBots.title')}
          description={t('settings.chatBots.description')}
        >
          <div id="chat-bots" className="-scroll-mt-12 space-y-10">
            <SlackBotSettings view={view} onSaved={setView} />
            <TeamsBotSettings view={view} onSaved={setView} />
          </div>
        </Section>
        <Section title={t('resetLinks.title')} description={t('resetLinks.description')}>
          <div id="reset-links" className="-scroll-mt-12">
            <PasswordResetLinks />
          </div>
        </Section>
        <Section title={t('settings.publicAddress.title')}>
          <PublicAddress publicUrl={view.publicUrl} />
        </Section>
        <Webhooks of="instance" />
      </Sections>
    </>
  );
}
