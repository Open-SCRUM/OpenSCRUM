import {
  ESTIMATE_WRITE_BACK,
  JIRA_DEPLOYMENTS,
  jiraDeploymentNames,
  TRACKERS,
  trackerNames,
  type AzureDevOpsChoices,
  type AzureEstimateField,
  type GitHubEstimateField,
  type JiraDeployment,
  type JiraSite,
  type TrackerConnection,
  type TrackerOAuthOutcome,
  type TrackerOptions,
  type TrackerProvider,
  type TrackerWriteBack,
} from '@openscrum/shared';
import { useEffect, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api, errorMessage } from '../api.ts';
import {
  isDesktopApp,
  openOAuthInSystemBrowser,
  returnToDesktopAppIfRequested,
} from '../lib/desktop.ts';
import { ConfirmButton, ErrorMessage, Field, Form, Section } from '../ui.tsx';

/**
 * The issue trackers an organisation can connect, one card each. Owners and
 * admins see every tracker; other members only see the ones that are
 * connected, and nothing at all if none are.
 */
export function Trackers({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation('settings');
  const [connections, setConnections] = useState<TrackerConnection[]>();
  const [options, setOptions] = useState<TrackerOptions>();
  // Owners and admins only: how each connected tracker is set to receive estimates.
  const [writeBack, setWriteBack] = useState<TrackerWriteBack[]>([]);
  const [error, setError] = useState<string>();
  // Set when the connections could not be loaded, so it is not mistaken for none being connected.
  const [loadFailed, setLoadFailed] = useState(false);
  const [params, setParams] = useSearchParams();
  // Set when a tracker sends an admin back here from its consent screen.
  const [returned] = useState(() => ({
    outcome: params.get('tracker') as TrackerOAuthOutcome | null,
    provider: TRACKERS.find((provider) => provider === params.get('provider')),
  }));
  // The sign-in an admin who can reach several Jira sites, or GitHub installations, is choosing one for.
  const [choosing, setChoosing] = useState(
    returned.outcome === 'choose_site' ? params.get('pending') : null,
  );

  const load = () => {
    if (canManage) api<TrackerWriteBack[]>('GET', '/api/trackers/write-back').then(setWriteBack, () => {});
    return api<TrackerConnection[]>('GET', '/api/trackers').then(
      (result) => {
        setLoadFailed(false);
        setConnections(result);
      },
      () => setLoadFailed(true),
    );
  };
  useEffect(() => {
    load();
    if (canManage) api<TrackerOptions>('GET', '/api/trackers/options').then(setOptions, () => {});
    // When this browser tab was opened by the desktop app to finish tracker OAuth,
    // hand the outcome straight back into the desktop app.
    if (params.has('tracker')) {
      if (returnToDesktopAppIfRequested(`${window.location.pathname}${window.location.search}`)) {
        return;
      }
      // Only say how connecting went once, not again after a reload.
      setParams({}, { replace: true });
    }
    const desktopConnect = params.get('desktop_tracker');
    if (canManage && desktopConnect && !isDesktopApp()) {
      const [provider, mode] = desktopConnect.split(':');
      const matched = TRACKERS.find((entry) => entry === provider);
      if (matched) {
        setParams({}, { replace: true });
        const request =
          mode === 'install' && matched === 'github'
            ? api<{ url: string }>('POST', '/api/trackers/github/install')
            : api<{ url: string }>('POST', `/api/trackers/${matched}/oauth`, {
                write: mode === 'write',
              });
        void request.then(
          ({ url }) => window.location.assign(url),
          (failure: Error) => setError(failure.message),
        );
      }
    }
  }, [canManage]);

  if (loadFailed) {
    return (
      <Section title={t('trackers.title')}>
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {t('trackers.loadFailed')}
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

  if (!connections) return null;

  const visible = TRACKERS.filter(
    (provider) => canManage || connections.some((entry) => entry.provider === provider),
  );
  if (visible.length === 0) return null;

  const disconnect = async (provider: TrackerProvider) => {
    setError(await errorMessage(api('DELETE', `/api/trackers/${provider}`)));
    await load();
  };

  return (
    <Section
      title={t('trackers.title')}
      description={canManage ? t('trackers.descriptionManageAll') : t('trackers.descriptionMember')}
    >
      <div className="space-y-4">
        <ErrorMessage>{error}</ErrorMessage>
        {canManage && returned.outcome && returned.provider && returned.outcome !== 'choose_site' && (
          <OAuthOutcomeMessage outcome={returned.outcome} provider={returned.provider} />
        )}
        {/* Each tracker is its own thing with its own state, so each gets a box. */}
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {visible.map((provider) => {
          const name = trackerNames[provider];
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
              {/* A member looking at a connected tracker has nothing to do here. */}
              {(canManage || !connection) && (
                <CardContent>
                  {connection ? (
                    <div className="space-y-4">
                      {writeBack.find((entry) => entry.provider === provider) && (
                        <EstimateSending
                          provider={provider}
                          settings={writeBack.find((entry) => entry.provider === provider)!}
                          onChanged={load}
                        />
                      )}
                      {provider === 'github' && writeBack.find((entry) => entry.provider === 'github' && entry.mode !== 'off') && (
                        <GitHubEstimateDestination
                          field={writeBack.find((entry) => entry.provider === 'github')!.estimateField ?? null}
                          onChanged={load}
                        />
                      )}
                      {provider === 'azure' && writeBack.find((entry) => entry.provider === 'azure' && entry.mode !== 'off') && (
                        <AzureEstimateDestination
                          field={writeBack.find((entry) => entry.provider === 'azure')!.azureEstimateField ?? null}
                          onChanged={load}
                        />
                      )}
                      <ConfirmButton
                        tone="destructive"
                        variant="outline"
                        title={t('trackers.disconnectTitle', { name })}
                        description={t('trackers.disconnectDescription')}
                        confirmLabel={t('disconnect')}
                        onConfirm={() => disconnect(provider)}
                      >
                        {t('disconnect')}
                      </ConfirmButton>
                    </div>
                  ) : (
                    <ConnectForm
                      provider={provider}
                      dataCenter={options?.jiraDataCenter ?? false}
                      oauth={options?.oauth.includes(provider) ?? false}
                      choosing={provider === returned.provider ? choosing : null}
                      onConnected={async () => {
                        setChoosing(null);
                        await load();
                      }}
                    />
                  )}
                </CardContent>
              )}
              {/* GitHub's milestones are its sprints, which everyone planning should know. */}
              {provider === 'github' && (
                <CardContent>
                  <p className="text-sm text-muted-foreground">{t('trackers.githubMilestones')}</p>
                </CardContent>
              )}
              {provider === 'gitlab' && (
                <CardContent>
                  <p className="text-sm text-muted-foreground">{t('trackers.gitlabNote')}</p>
                </CardContent>
              )}
            </Card>
          );
          })}
        </div>
      </div>
    </Section>
  );
}

/**
 * Whether agreed estimates are written back to this tracker's issues. A
 * connection made with OAuth without write access is offered to be connected
 * again with it, instead of the choice.
 */
function EstimateSending({
  provider,
  settings,
  onChanged,
}: {
  provider: TrackerProvider;
  settings: TrackerWriteBack;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation('settings');
  const [error, setError] = useState<string>();
  const id = useId();
  const name = trackerNames[provider];

  return (
    <div className="space-y-2">
      {settings.canWrite ? (
        <>
          <Label htmlFor={id}>{t('trackers.sendEstimatesTo', { name })}</Label>
          <NativeSelect
            id={id}
            value={settings.mode}
            onChange={async (event) => {
              setError(
                await errorMessage(
                  api('PUT', `/api/trackers/${provider}/write-back`, { mode: event.target.value }),
                ),
              );
              await onChanged();
            }}
          >
            {ESTIMATE_WRITE_BACK.map((mode) => (
              <NativeSelectOption key={mode} value={mode}>
                {t(`trackers.sending.${mode}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <p className="text-sm text-muted-foreground">
            {t(`trackers.sendingNote.${provider}.${settings.method === 'oauth' ? 'oauth' : 'token'}`, {
              name,
            })}
          </p>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {t('trackers.connectAgainNote', { name })}
          </p>
          <ConnectWithOAuth provider={provider} write label={t('trackers.connectAgain')} />
        </>
      )}
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );
}

/**
 * GitHub only: where agreed estimates go. A number field of one of the
 * connection's projects, or, without one, an `estimate: N` label.
 */
function GitHubEstimateDestination({
  field,
  onChanged,
}: {
  field: GitHubEstimateField | null;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation('settings');
  const [fields, setFields] = useState<GitHubEstimateField[]>();
  const [error, setError] = useState<string>();
  const id = useId();
  useEffect(() => {
    api<GitHubEstimateField[]>('GET', '/api/trackers/github/estimate-fields').then(setFields, (failure: Error) =>
      setError(failure.message),
    );
  }, []);

  const same = (a: GitHubEstimateField, b: GitHubEstimateField) => a.projectId === b.projectId && a.fieldId === b.fieldId;
  // The chosen field stays listed while the list loads, or if GitHub no longer has it.
  const choices = [...(field && !fields?.some((each) => same(each, field)) ? [field] : []), ...(fields ?? [])];

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{t('trackers.githubEstimateTo')}</Label>
      <NativeSelect
        id={id}
        value={field ? String(choices.findIndex((each) => same(each, field))) : ''}
        onChange={async (event) => {
          const chosen = choices[Number(event.target.value)];
          setError(
            await errorMessage(
              api('PUT', '/api/trackers/github/estimate-field', {
                field: event.target.value && chosen ? { projectId: chosen.projectId, fieldId: chosen.fieldId } : null,
              }),
            ),
          );
          await onChanged();
        }}
      >
        <NativeSelectOption value="">{t('trackers.githubEstimateLabel')}</NativeSelectOption>
        {choices.map((each, index) => (
          <NativeSelectOption key={`${each.projectId} ${each.fieldId}`} value={String(index)}>
            {t('trackers.githubEstimateField', { project: each.projectTitle, field: each.fieldName })}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <p className="text-sm text-muted-foreground">{t('trackers.githubEstimateNote')}</p>
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );
}

/**
 * Azure DevOps only: where agreed estimates go. The field each project's
 * process has (Story Points, Effort or Size), or a number field chosen instead.
 */
function AzureEstimateDestination({
  field,
  onChanged,
}: {
  field: AzureEstimateField | null;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation('settings');
  const [fields, setFields] = useState<AzureEstimateField[]>();
  const [error, setError] = useState<string>();
  const id = useId();
  useEffect(() => {
    api<AzureEstimateField[]>('GET', '/api/trackers/azure/estimate-fields').then(setFields, (failure: Error) =>
      setError(failure.message),
    );
  }, []);

  // The chosen field stays listed while the list loads, or if Azure DevOps no longer has it.
  const choices = [
    ...(field && !fields?.some((each) => each.referenceName === field.referenceName) ? [field] : []),
    ...(fields ?? []),
  ];

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{t('trackers.azureEstimateTo')}</Label>
      <NativeSelect
        id={id}
        value={field?.referenceName ?? ''}
        onChange={async (event) => {
          setError(
            await errorMessage(api('PUT', '/api/trackers/azure/estimate-field', { field: event.target.value || null })),
          );
          await onChanged();
        }}
      >
        <NativeSelectOption value="">{t('trackers.azureEstimateProcess')}</NativeSelectOption>
        {choices.map((each) => (
          <NativeSelectOption key={each.referenceName} value={each.referenceName}>
            {each.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <p className="text-sm text-muted-foreground">{t('trackers.azureEstimateNote')}</p>
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );
}

/** What an admin is told when they come back from a tracker's consent screen. */
function OAuthOutcomeMessage({
  outcome,
  provider,
}: {
  outcome: TrackerOAuthOutcome;
  provider: TrackerProvider;
}) {
  const { t } = useTranslation('settings');
  const name = trackerNames[provider];
  // What went well, or is under way, rather than wrong.
  const news: Partial<Record<TrackerOAuthOutcome, string>> = {
    connected: t('trackers.outcome.connected', { name }),
    install_requested: t('trackers.outcome.installRequested'),
    github_installed: t('trackers.outcome.githubInstalled'),
  };
  if (news[outcome]) {
    return (
      <Alert>
        <AlertDescription>{news[outcome]}</AlertDescription>
      </Alert>
    );
  }
  const reasons: Partial<Record<TrackerOAuthOutcome, string>> = {
    cancelled: t('trackers.outcome.cancelled', { name }),
    not_admin: t('trackers.outcome.notAdmin', { name }),
    no_site:
      provider === 'github'
        ? t('trackers.outcome.noInstallation')
        : provider === 'azure'
          ? t('trackers.outcome.noAzureOrganization')
          : t('trackers.outcome.noSite'),
    not_github_owner: t('trackers.outcome.notGitHubOwner'),
  };
  return <ErrorMessage>{reasons[outcome] ?? t('trackers.outcome.failed', { name })}</ErrorMessage>;
}

function ConnectForm({
  provider,
  dataCenter,
  oauth,
  choosing,
  onConnected,
}: {
  provider: TrackerProvider;
  /** Whether Jira Data Center can be offered. It cannot on a hosted server. */
  dataCenter: boolean;
  /** Whether the operator has set this tracker up for "Connect with". */
  oauth: boolean;
  /** Set when an admin has agreed at Atlassian (or GitHub) and still has to choose a site (or account). */
  choosing: string | null;
  onConnected: () => Promise<void>;
}) {
  const { t } = useTranslation('settings');
  const [deployment, setDeployment] = useState<JiraDeployment>('cloud');
  const deploymentId = useId();
  const server = provider === 'jira' && dataCenter && deployment === 'datacenter';
  if (choosing && (provider === 'jira' || provider === 'github')) {
    return <ChooseSite provider={provider} pending={choosing} onConnected={onConnected} />;
  }
  if (choosing && provider === 'azure') {
    return <ChooseAzureDevOps pending={choosing} onConnected={onConnected} />;
  }

  // Data Center has no OAuth: it is only for Jira Cloud.
  const withOAuth = oauth && !server;

  return (
    <div className="space-y-4">
      {withOAuth && <ConnectWithOAuth provider={provider} />}
      {/* Connecting signs in where the app is installed; installing it on another account is its own step. */}
      {withOAuth && provider === 'github' && (
        <>
          <p className="text-sm text-muted-foreground">{t('trackers.githubConnectNote')}</p>
          <ConnectWithOAuth provider="github" install label={t('trackers.githubInstallElsewhere')} />
        </>
      )}
      {withOAuth && provider === 'azure' && (
        <p className="text-sm text-muted-foreground">{t('trackers.azureConnectNote')}</p>
      )}
      {withOAuth && <p className="text-sm text-muted-foreground">{t('trackers.pasteInstead')}</p>}
      <Form
        submitLabel={t('trackers.connect', { name: trackerNames[provider] })}
        action={async (details) => {
          const error = await errorMessage(api('PUT', `/api/trackers/${provider}`, details));
          if (!error) await onConnected();
          return error;
        }}
      >
        {provider === 'jira' && dataCenter && (
          <div className="space-y-2">
            <Label htmlFor={deploymentId}>{t('trackers.jiraEdition')}</Label>
            <NativeSelect
              id={deploymentId}
              name="deployment"
              value={deployment}
              onChange={(event) => setDeployment(event.target.value as JiraDeployment)}
            >
              {JIRA_DEPLOYMENTS.map((value) => (
                <NativeSelectOption key={value} value={value}>
                  {jiraDeploymentNames[value]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        )}
        {server ? (
          <>
            <Field
              label={t('trackers.jiraAddress')}
              name="siteUrl"
              // i18n-ignore: an example address, the same in every language
              placeholder="https://jira.yourcompany.com"
              hint={t('trackers.jiraAddressHint')}
              required
            />
            <Field
              label={t('trackers.personalAccessToken')}
              name="token"
              type="password"
              autoComplete="off"
              required
              hint={t('trackers.personalAccessTokenHint')}
            />
          </>
        ) : provider === 'jira' ? (
          <>
            <Field
              label={t('trackers.jiraAddress')}
              name="siteUrl"
              // i18n-ignore: an example address, the same in every language
              placeholder="yourcompany.atlassian.net"
              required
            />
            <Field label={t('trackers.jiraEmail')} name="email" type="email" required />
            <Field
              label={t('trackers.apiToken')}
              name="token"
              type="password"
              autoComplete="off"
              required
              hint={
                <Trans
                  t={t}
                  i18nKey="trackers.apiTokenHint"
                  components={{
                    a: (
                      <a
                        className="text-brand-text underline underline-offset-4"
                        href="https://id.atlassian.com/manage-profile/security/api-tokens"
                        target="_blank"
                        rel="noreferrer"
                      />
                    ),
                  }}
                />
              }
            />
          </>
        ) : provider === 'azure' ? (
          <>
            <Field
              label={t('trackers.azureOrganization')}
              name="organization"
              // i18n-ignore: an example address, the same in every language
              placeholder="dev.azure.com/yourcompany"
              hint={t('trackers.azureOrganizationHint')}
              required
            />
            <Field label={t('trackers.azureProject')} name="project" hint={t('trackers.azureProjectHint')} />
            <Field
              label={t('trackers.personalAccessToken')}
              name="token"
              type="password"
              autoComplete="off"
              required
              hint={t('trackers.azureTokenHint')}
            />
          </>
        ) : provider === 'github' ? (
          <Field
            label={t('trackers.githubToken')}
            name="token"
            type="password"
            autoComplete="off"
            required
            hint={
              <Trans
                t={t}
                i18nKey="trackers.githubTokenHint"
                components={{
                  a: (
                    <a
                      className="text-brand-text underline underline-offset-4"
                      href="https://github.com/settings/personal-access-tokens/new"
                      target="_blank"
                      rel="noreferrer"
                    />
                  ),
                }}
              />
            }
          />
        ) : provider === 'gitlab' ? (
          <>
            <Field
              label={t('trackers.gitlabAddress')}
              name="siteUrl"
              // i18n-ignore: an example address, the same in every language
              placeholder="https://gitlab.com"
              hint={t('trackers.gitlabAddressHint')}
            />
            <Field
              label={t('trackers.gitlabToken')}
              name="token"
              type="password"
              autoComplete="off"
              required
              hint={t('trackers.gitlabTokenHint')}
            />
          </>
        ) : (
          <Field
            label={t('trackers.apiKey')}
            name="token"
            type="password"
            autoComplete="off"
            required
            hint={t('trackers.apiKeyHint')}
          />
        )}
      </Form>
    </div>
  );
}

/** Sends an admin to the tracker to agree, and the tracker sends them back to Settings. */
function ConnectWithOAuth({
  provider,
  write = false,
  install = false,
  label,
}: {
  provider: TrackerProvider;
  /** Also ask for the access to change issues, so that estimates can be sent. */
  write?: boolean;
  /** GitHub only: install the app on an account first, rather than sign in to connect where it is. */
  install?: boolean;
  label?: string;
}) {
  const { t } = useTranslation('settings');
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant={install ? 'outline' : 'default'}
        disabled={pending}
        onClick={async () => {
          setPending(true);
          setError(undefined);
          try {
            if (isDesktopApp()) {
              const mode = install ? 'install' : write ? 'write' : 'read';
              const opened = await openOAuthInSystemBrowser(
                `/settings?${new URLSearchParams({ desktop_tracker: `${provider}:${mode}` })}`,
              );
              if (opened) {
                setPending(false);
                return;
              }
            }
            const { url } = install
              ? await api<{ url: string }>('POST', '/api/trackers/github/install')
              : await api<{ url: string }>('POST', `/api/trackers/${provider}/oauth`, { write });
            window.location.assign(url);
          } catch (failure) {
            setError((failure as Error).message);
            setPending(false);
          }
        }}
      >
        {label ?? t('trackers.connectWith', { name: trackerNames[provider] })}
      </Button>
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );
}

/**
 * After signing in with Microsoft: which Azure DevOps organisation to
 * connect, and in it every project (for a Project Collection Administrator)
 * or one the person administers. Only what Azure DevOps says they administer
 * is offered.
 */
function ChooseAzureDevOps({ pending, onConnected }: { pending: string; onConnected: () => Promise<void> }) {
  const { t } = useTranslation('settings');
  const [organizations, setOrganizations] = useState<JiraSite[]>();
  const [organization, setOrganization] = useState('');
  const [choices, setChoices] = useState<AzureDevOpsChoices>();
  const [error, setError] = useState<string>();
  const [expired, setExpired] = useState(false);
  const organizationId = useId();
  const projectId = useId();
  useEffect(() => {
    api<JiraSite[]>('GET', `/api/trackers/azure/oauth/sites?${new URLSearchParams({ pending })}`).then(
      (found) => {
        setOrganizations(found);
        setOrganization(found[0]?.id ?? '');
      },
      () => setExpired(true),
    );
  }, [pending]);
  useEffect(() => {
    if (!organization) return;
    // An answer for an organisation chosen before this one is not shown.
    let stale = false;
    setChoices(undefined);
    setError(undefined);
    api<AzureDevOpsChoices>('GET', `/api/trackers/azure/oauth/projects?${new URLSearchParams({ pending, organization })}`).then(
      (found) => !stale && setChoices(found),
      (failure: Error) => !stale && setError(failure.message),
    );
    return () => {
      stale = true;
    };
  }, [pending, organization]);

  if (expired) return <ErrorMessage>{t('trackers.signInExpiredAzure')}</ErrorMessage>;
  if (!organizations) return null;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor={organizationId}>{t('trackers.azureChooseOrganization')}</Label>
        <NativeSelect id={organizationId} value={organization} onChange={(event) => setOrganization(event.target.value)}>
          {organizations.map((each) => (
            <NativeSelectOption key={each.id} value={each.id}>
              {each.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      {choices && (
        <Form
          key={organization}
          submitLabel={t('trackers.connect', { name: trackerNames.azure })}
          action={async (values) => {
            const failure = await errorMessage(
              api('POST', '/api/trackers/azure/oauth/site', {
                pending,
                organization,
                projectId: values.projectId || null,
              }),
            );
            if (!failure) await onConnected();
            return failure;
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={projectId}>{t('trackers.azureChooseProject')}</Label>
            <NativeSelect id={projectId} name="projectId">
              {choices.all && <NativeSelectOption value="">{t('trackers.azureAllProjects')}</NativeSelectOption>}
              {choices.projects.map((project) => (
                <NativeSelectOption key={project.id} value={project.id}>
                  {project.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <p className="text-sm text-muted-foreground">{t('trackers.azureChooseProjectHint')}</p>
          </div>
        </Form>
      )}
    </div>
  );
}

/**
 * After agreeing: which of the Jira sites the Atlassian account reaches, or
 * which of the GitHub accounts the app is installed on, to connect.
 */
function ChooseSite({
  provider,
  pending,
  onConnected,
}: {
  provider: 'jira' | 'github';
  pending: string;
  onConnected: () => Promise<void>;
}) {
  const { t } = useTranslation('settings');
  const [sites, setSites] = useState<JiraSite[]>();
  const [expired, setExpired] = useState(false);
  const siteId = useId();
  useEffect(() => {
    api<JiraSite[]>('GET', `/api/trackers/${provider}/oauth/sites?${new URLSearchParams({ pending })}`).then(
      setSites,
      () => setExpired(true),
    );
  }, [provider, pending]);

  if (expired) {
    return <ErrorMessage>{t(provider === 'jira' ? 'trackers.signInExpired' : 'trackers.signInExpiredGitHub')}</ErrorMessage>;
  }
  if (!sites) return null;
  return (
    <Form
      submitLabel={t('trackers.connect', { name: trackerNames[provider] })}
      action={async (values) => {
        const error = await errorMessage(
          api('POST', `/api/trackers/${provider}/oauth/site`, { pending, cloudId: values.cloudId }),
        );
        if (!error) await onConnected();
        return error;
      }}
    >
      <div className="space-y-2">
        <Label htmlFor={siteId}>{t(provider === 'jira' ? 'trackers.jiraSite' : 'trackers.githubAccount')}</Label>
        <NativeSelect id={siteId} name="cloudId">
          {sites.map((site) => (
            <NativeSelectOption key={site.id} value={site.id}>
              {provider === 'jira' ? (
                <>
                  {site.name} ({new URL(site.url).hostname})
                </>
              ) : (
                site.name
              )}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
    </Form>
  );
}
