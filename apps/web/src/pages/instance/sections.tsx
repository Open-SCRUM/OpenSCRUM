import { INSTANCE_SETTINGS, trackerNames, type InstanceSettingKey, type InstanceSettingsView } from '@openscrum/shared';
import { Check, Copy, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { api } from '../../api.ts';
import { ErrorMessage } from '../../ui.tsx';

// The forms of the instance settings page. The first-run wizard (pages/setup)
// uses the same ones, so a setting is edited the same way in both places.

/** What the person has changed in a form and not yet saved: a new value, or null to remove one. */
type Draft = Partial<Record<InstanceSettingKey, string | null>>;

/** `multiline` is for a value of several lines, such as a private key, which a one-line field would run together. */
type FieldOptions = { label: string; hint?: ReactNode; placeholder?: string; multiline?: boolean };

/** What a form lets its contents do. */
type FormTools = {
  field: (key: InstanceSettingKey, options: FieldOptions) => ReactNode;
  /** Marks a setting to be removed when saved, or forgets a change to it. */
  remove: (key: InstanceSettingKey) => void;
  forget: (key: InstanceSettingKey) => void;
};

/** An address to copy into another service's settings, with a button that copies it. */
export function CopyValue({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation('instance');
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="flex gap-2">
        <code
          className="min-w-0 flex-1 truncate rounded-md border bg-muted px-3 py-2 text-sm"
          title={value}
        >
          {value}
        </code>
        <Button
          type="button"
          variant="outline"
          aria-label={t('form.copyLabel', { label })}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch {
              // Browsers only allow copying on HTTPS or localhost. On a plain
              // HTTP address, show the address so it can be copied by hand.
              prompt(t('form.copyPrompt'), value);
            }
          }}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? t('form.copied') : t('form.copy')}
        </Button>
      </div>
    </div>
  );
}

/**
 * A group of settings with one Save button. A setting the server's
 * environment sets is shown as that and cannot be edited. Nothing is sent for
 * a setting that has not been touched, and a secret is never shown again once
 * saved: leaving it empty keeps it.
 */
export function SettingsForm({
  view,
  keys,
  onSaved,
  children,
}: {
  view: InstanceSettingsView;
  keys: InstanceSettingKey[];
  onSaved: (view: InstanceSettingsView) => void;
  children: (tools: FormTools) => ReactNode;
}) {
  const { t } = useTranslation('instance');
  const [draft, setDraft] = useState<Draft>({});
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);

  // A secret left empty is one the person has not touched.
  const values = Object.fromEntries(
    keys
      .filter((key) => draft[key] !== undefined && !(INSTANCE_SETTINGS[key].secret && draft[key] === ''))
      .map((key) => [key, draft[key]]),
  );

  const change = (key: InstanceSettingKey, value: string | null | undefined) => {
    setDraft((current) => {
      const { [key]: _, ...rest } = current;
      return value === undefined ? rest : { ...rest, [key]: value };
    });
    setSaved(false);
  };

  const field = (key: InstanceSettingKey, { label, hint, placeholder, multiline = false }: FieldOptions) => {
    const state = view.settings[key];
    const secret = INSTANCE_SETTINGS[key].secret;
    if (state.source === 'environment') {
      return (
        <div key={key} className="space-y-1.5">
          <Label>{label}</Label>
          <p className="text-sm text-muted-foreground">
            {state.last4 ? t('form.fromEnvironmentEnding', { last4: state.last4 }) : t('form.fromEnvironment')}
          </p>
        </div>
      );
    }
    const removing = draft[key] === null;
    const shared = {
      id: key,
      'aria-describedby': hint ? `${key}-hint` : undefined,
      className: 'min-w-0 flex-1',
      autoComplete: 'off',
      value: removing ? '' : (draft[key] ?? (secret ? '' : (state.value ?? ''))),
      placeholder: removing
        ? t('form.willBeRemoved')
        : secret && state.source
          ? state.last4
            ? t('form.secretSetEnding', { last4: state.last4 })
            : t('form.secretSet')
          : placeholder,
      readOnly: removing,
    };
    return (
      <div key={key} className="space-y-1.5">
        <Label htmlFor={key}>{label}</Label>
        <div className="flex gap-2">
          {multiline ? (
            // A secret of several lines is not shown again once saved, so it needs no hiding as it is typed.
            <Textarea {...shared} rows={4} spellCheck={false} onChange={(event) => change(key, event.target.value)} />
          ) : (
            <Input
              {...shared}
              type={secret ? 'password' : 'text'}
              onChange={(event) => change(key, event.target.value)}
            />
          )}
          {secret && state.source === 'app' && (
            <Button
              type="button"
              variant="outline"
              onClick={() => change(key, removing ? undefined : null)}
            >
              {removing ? t('form.keep') : t('form.remove')}
            </Button>
          )}
        </div>
        {hint && (
          <p id={`${key}-hint`} className="text-sm text-muted-foreground">
            {hint}
          </p>
        )}
      </div>
    );
  };

  return (
    <form
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        try {
          onSaved(await api<InstanceSettingsView>('PUT', '/api/instance/settings', { values }));
          setDraft({});
          setError(undefined);
          setSaved(true);
        } catch (failure) {
          setError((failure as Error).message);
          setSaved(false);
        }
        setPending(false);
      }}
    >
      {children({ field, remove: (key) => change(key, null), forget: (key) => change(key, undefined) })}
      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending || Object.keys(values).length === 0}>
          {t('form.save')}
        </Button>
        {saved && <span className="text-sm text-muted-foreground">{t('form.saved')}</span>}
      </div>
    </form>
  );
}

type EmailProvider = 'none' | 'resend' | 'smtp';

export function EmailSection({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { t } = useTranslation('instance');
  const { RESEND_API_KEY: resend, SMTP_URL: smtp, EMAIL_FROM: from } = view.settings;
  // A provider the environment sets cannot be changed, so then it is the only one shown.
  const fixed: EmailProvider | undefined =
    resend.source === 'environment' ? 'resend' : smtp.source === 'environment' ? 'smtp' : undefined;
  const saved: EmailProvider = fixed ?? (resend.source ? 'resend' : smtp.source ? 'smtp' : 'none');
  const [provider, setProvider] = useState<EmailProvider>(saved);
  const [test, setTest] = useState<{ ok: boolean; message: string }>();
  const [testing, setTesting] = useState(false);

  return (
    <div className="space-y-6">
      <SettingsForm
        view={view}
        keys={['EMAIL_FROM', 'RESEND_API_KEY', 'SMTP_URL']}
        onSaved={(next) => {
          onSaved(next);
          setTest(undefined);
        }}
      >
        {({ field, remove, forget }) => (
          <>
            {!fixed && (
              <div className="space-y-1.5">
                <Label htmlFor="email-provider">{t('email.provider')}</Label>
                <NativeSelect
                  id="email-provider"
                  value={provider}
                  onChange={(event) => {
                    const chosen = event.target.value as EmailProvider;
                    setProvider(chosen);
                    // Choosing one provider removes the other, and none removes both.
                    const others = {
                      RESEND_API_KEY: chosen !== 'resend' && resend.source,
                      SMTP_URL: chosen !== 'smtp' && smtp.source,
                      EMAIL_FROM: chosen === 'none' && from.source,
                    } as const;
                    for (const [key, removed] of Object.entries(others)) {
                      (removed ? remove : forget)(key as InstanceSettingKey);
                    }
                  }}
                >
                  <NativeSelectOption value="none">{t('email.providers.none')}</NativeSelectOption>
                  <NativeSelectOption value="resend">{t('email.providers.resend')}</NativeSelectOption>
                  <NativeSelectOption value="smtp">{t('email.providers.smtp')}</NativeSelectOption>
                </NativeSelect>
              </div>
            )}
            {provider === 'resend' && field('RESEND_API_KEY', { label: t('email.resendKey'), placeholder: 're_…' })}
            {provider === 'smtp' &&
              field('SMTP_URL', {
                label: t('email.smtpAddress'),
                placeholder: 'smtps://user:password@smtp.example.com:465',
                hint: t('email.smtpHint'),
              })}
            {provider !== 'none' &&
              field('EMAIL_FROM', {
                label: t('email.sendFrom'),
                placeholder: 'OpenSCRUM <noreply@scrum.example.com>',
              })}
          </>
        )}
      </SettingsForm>
      {saved !== 'none' && (
        <div className="space-y-2">
          <Button
            type="button"
            variant="outline"
            disabled={testing}
            onClick={async () => {
              setTesting(true);
              try {
                const { sentTo } = await api<{ sentTo: string }>('POST', '/api/instance/settings/test-email');
                setTest({ ok: true, message: t('email.testSent', { address: sentTo }) });
              } catch (failure) {
                setTest({ ok: false, message: (failure as Error).message });
              }
              setTesting(false);
            }}
          >
            {t('email.sendTest')}
          </Button>
          <p className="text-sm text-muted-foreground">{t('email.testHint')}</p>
          {test && (test.ok ? <p className="text-sm">{test.message}</p> : <ErrorMessage>{test.message}</ErrorMessage>)}
        </div>
      )}
    </div>
  );
}

/** Where the documentation explains how to register each app, which lives on the project's own site so it works from any install. */
const DOCS = 'https://docs.open-scrum.com/self-hosting/external-apps';
const APP_DOCS = {
  MICROSOFT: `${DOCS}#sign-in-with-microsoft`,
  GOOGLE: `${DOCS}#sign-in-with-google`,
  OIDC: `${DOCS}#sign-in-with-oidc`,
  LINEAR: `${DOCS}#connect-with-linear`,
  JIRA: `${DOCS}#connect-with-jira`,
  GITHUB: `${DOCS}#connect-with-github`,
  AZURE: `${DOCS}#connect-with-azure-devops`,
  GITLAB: `${DOCS}#connect-with-gitlab`,
  NOTION: `${DOCS}#connect-with-notion`,
  SLACK_BOT: `${DOCS}#slack-bot`,
  TEAMS_BOT: `${DOCS}#microsoft-teams-bot`,
};

/**
 * Azure DevOps signs in with the Microsoft app people sign in with, so it
 * has nothing of its own to enter: only the redirect address to add to that
 * app, and a guide to giving it access to Azure DevOps.
 */
export function AzureDevOpsSettings({ view }: { view: InstanceSettingsView }) {
  const { t } = useTranslation('instance');
  return (
    <div className="space-y-4">
      <h3 className="font-medium">{trackerNames.azure}</h3>
      <p className="text-sm text-muted-foreground">{t('azure.usesMicrosoft')}</p>
      <p className="text-sm text-muted-foreground">
        <a className="text-brand-text underline underline-offset-4" href={APP_DOCS.AZURE} target="_blank" rel="noreferrer">
          {t('azure.guide')}
        </a>
      </p>
      {view.redirectUrls.azure.map((url) => (
        <CopyValue key={url} label={t('app.redirectAddress')} value={url} />
      ))}
      <p className="text-sm text-muted-foreground">
        {view.settings.MICROSOFT_CLIENT_ID.source && view.settings.MICROSOFT_CLIENT_SECRET.source
          ? t('azure.ready')
          : t('azure.needsMicrosoft')}
      </p>
    </div>
  );
}

/** An app registered with a provider: its redirect addresses to copy, a guide to registering it, and its client ID and secret. */
export function AppSettings({
  name,
  prefix,
  redirects,
  view,
  onSaved,
}: {
  name: string;
  prefix: 'MICROSOFT' | 'GOOGLE' | 'LINEAR' | 'JIRA' | 'NOTION';
  redirects: string[];
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { t } = useTranslation('instance');
  return (
    <div className="space-y-4">
      <h3 className="font-medium">{name}</h3>
      <p className="text-sm text-muted-foreground">
        <a
          className="text-brand-text underline underline-offset-4"
          href={APP_DOCS[prefix]}
          target="_blank"
          rel="noreferrer"
        >
          {t('app.register', { name })}
        </a>
      </p>
      {redirects.map((url, index) => (
        <CopyValue
          key={url}
          label={redirects.length > 1 ? t('app.redirectAddressNumbered', { number: index + 1 }) : t('app.redirectAddress')}
          value={url}
        />
      ))}
      <SettingsForm
        view={view}
        keys={[`${prefix}_CLIENT_ID`, `${prefix}_CLIENT_SECRET`]}
        onSaved={onSaved}
      >
        {({ field }) => (
          <>
            {field(`${prefix}_CLIENT_ID`, { label: t('app.clientId') })}
            {field(`${prefix}_CLIENT_SECRET`, { label: t('app.clientSecret') })}
          </>
        )}
      </SettingsForm>
    </div>
  );
}

/** Generic OpenID Connect (OIDC) sign-in configuration (Keycloak, Authentik, Okta and custom IdPs). */
export function OidcSettings({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { t } = useTranslation('instance');
  return (
    <div className="space-y-4">
      <h3 className="font-medium">{t('oidc.title')}</h3>
      <p className="text-sm text-muted-foreground">{t('oidc.description')}</p>
      <p className="text-sm text-muted-foreground">
        <a className="text-brand-text underline underline-offset-4" href={APP_DOCS.OIDC} target="_blank" rel="noreferrer">
          {t('oidc.guide')}
        </a>
      </p>
      {view.redirectUrls.oidc.map((url) => (
        <CopyValue key={url} label={t('app.redirectAddress')} value={url} />
      ))}
      <SettingsForm
        view={view}
        keys={[
          'OIDC_ISSUER_URL',
          'OIDC_CLIENT_ID',
          'OIDC_CLIENT_SECRET',
          'OIDC_DISPLAY_NAME',
          'OIDC_SCOPES',
          'OIDC_ALLOWED_DOMAINS',
        ]}
        onSaved={onSaved}
      >
        {({ field }) => (
          <>
            {field('OIDC_ISSUER_URL', {
              label: t('oidc.issuerUrl'),
              placeholder: 'https://idp.example.com/realms/acme',
              hint: t('oidc.issuerHint'),
            })}
            {field('OIDC_CLIENT_ID', { label: t('app.clientId') })}
            {field('OIDC_CLIENT_SECRET', { label: t('app.clientSecret') })}
            {field('OIDC_DISPLAY_NAME', {
              label: t('oidc.displayName'),
              placeholder: t('oidc.displayNamePlaceholder'),
              hint: t('oidc.displayNameHint'),
            })}
            {field('OIDC_SCOPES', {
              label: t('oidc.scopes'),
              placeholder: 'openid email profile',
              hint: t('oidc.scopesHint'),
            })}
            {field('OIDC_ALLOWED_DOMAINS', {
              label: t('oidc.allowedDomains'),
              placeholder: 'example.com, corp.example.com',
              hint: t('oidc.allowedDomainsHint'),
            })}
          </>
        )}
      </SettingsForm>
    </div>
  );
}

/** Instance-level toggle to disable email and password sign-in once at least one SSO provider is configured. */
export function PasswordSignInSettings({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { t } = useTranslation('instance');
  const state = view.settings.DISABLE_PASSWORD_SIGN_IN;
  const savedDisabled = state.value === 'true';
  const [disabled, setDisabled] = useState(savedDisabled);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);

  const hasMicrosoft = Boolean(view.settings.MICROSOFT_CLIENT_ID.source && view.settings.MICROSOFT_CLIENT_SECRET.source);
  const hasGoogle = Boolean(view.settings.GOOGLE_CLIENT_ID.source && view.settings.GOOGLE_CLIENT_SECRET.source);
  const hasOidc = Boolean(
    view.settings.OIDC_ISSUER_URL.source &&
      view.settings.OIDC_CLIENT_ID.source &&
      view.settings.OIDC_CLIENT_SECRET.source,
  );
  const hasAnySso = hasMicrosoft || hasGoogle || hasOidc;
  const dirty = disabled !== savedDisabled;

  return (
    <div className="space-y-4">
      <h3 className="font-medium">{t('passwordSignIn.title')}</h3>
      <p className="text-sm text-muted-foreground">{t('passwordSignIn.description')}</p>
      {state.source === 'environment' ? (
        <div className="space-y-1.5">
          <p className="text-sm font-medium">
            {savedDisabled ? t('passwordSignIn.statusDisabled') : t('passwordSignIn.statusEnabled')}
          </p>
          <p className="text-sm text-muted-foreground">{t('form.fromEnvironment')}</p>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            setPending(true);
            try {
              const next = await api<InstanceSettingsView>('PUT', '/api/instance/settings', {
                values: { DISABLE_PASSWORD_SIGN_IN: disabled ? 'true' : null },
              });
              onSaved(next);
              setError(undefined);
              setSaved(true);
            } catch (failure) {
              setError((failure as Error).message);
              setSaved(false);
            }
            setPending(false);
          }}
        >
          <div className="flex items-start gap-3">
            <Checkbox
              id="disable-password-sign-in"
              checked={disabled}
              disabled={!hasAnySso && !savedDisabled}
              onCheckedChange={(checked) => {
                setDisabled(checked === true);
                setSaved(false);
              }}
            />
            <div className="space-y-1">
              <Label htmlFor="disable-password-sign-in" className="cursor-pointer">
                {t('passwordSignIn.disableLabel')}
              </Label>
              <p className="text-sm text-muted-foreground">
                {hasAnySso ? t('passwordSignIn.disableHint') : t('passwordSignIn.requiresProvider')}
              </p>
            </div>
          </div>
          {disabled && (
            <Alert>
              <TriangleAlert />
              <AlertDescription>{t('passwordSignIn.recoveryHint')}</AlertDescription>
            </Alert>
          )}
          <ErrorMessage>{error}</ErrorMessage>
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={pending || !dirty}>
              {t('form.save')}
            </Button>
            {saved && <span className="text-sm text-muted-foreground">{t('form.saved')}</span>}
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * The GitHub App GitHub is connected through: the address to give it as its
 * callback and setup URL, a guide to registering it, and the five things
 * GitHub shows once it is registered.
 */
export function GitHubAppSettings({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { t } = useTranslation('instance');
  return (
    <div className="space-y-4">
      <h3 className="font-medium">{trackerNames.github}</h3>
      <p className="text-sm text-muted-foreground">
        <a className="text-brand-text underline underline-offset-4" href={APP_DOCS.GITHUB} target="_blank" rel="noreferrer">
          {t('app.register', { name: trackerNames.github })}
        </a>
      </p>
      {view.redirectUrls.github.map((url) => (
        <CopyValue key={url} label={t('github.callbackUrl')} value={url} />
      ))}
      <p className="text-sm text-muted-foreground">{t('github.callbackHint')}</p>
      <SettingsForm
        view={view}
        keys={['GITHUB_APP_ID', 'GITHUB_APP_SLUG', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET']}
        onSaved={onSaved}
      >
        {({ field }) => (
          <>
            {field('GITHUB_APP_ID', { label: t('github.appId') })}
            {field('GITHUB_APP_SLUG', { label: t('github.slug'), hint: t('github.slugHint') })}
            {field('GITHUB_APP_PRIVATE_KEY', { label: t('github.privateKey'), hint: t('github.privateKeyHint'), multiline: true })}
            {field('GITHUB_CLIENT_ID', { label: t('app.clientId') })}
            {field('GITHUB_CLIENT_SECRET', { label: t('app.clientSecret') })}
          </>
        )}
      </SettingsForm>
    </div>
  );
}

/** The GitLab OAuth application (for GitLab.com, or a self-managed GitLab server when Base URL is set). */
export function GitLabAppSettings({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { t } = useTranslation('instance');
  return (
    <div className="space-y-4">
      <h3 className="font-medium">{trackerNames.gitlab}</h3>
      <p className="text-sm text-muted-foreground">
        <a className="text-brand-text underline underline-offset-4" href={APP_DOCS.GITLAB} target="_blank" rel="noreferrer">
          {t('app.register', { name: trackerNames.gitlab })}
        </a>
      </p>
      {view.redirectUrls.gitlab.map((url) => (
        <CopyValue key={url} label={t('app.redirectAddress')} value={url} />
      ))}
      <SettingsForm
        view={view}
        keys={['GITLAB_BASE_URL', 'GITLAB_CLIENT_ID', 'GITLAB_CLIENT_SECRET']}
        onSaved={onSaved}
      >
        {({ field }) => (
          <>
            {field('GITLAB_BASE_URL', {
              label: t('gitlab.baseUrl'),
              placeholder: 'https://gitlab.com',
              hint: t('gitlab.baseUrlHint'),
            })}
            {field('GITLAB_CLIENT_ID', { label: t('app.clientId') })}
            {field('GITLAB_CLIENT_SECRET', { label: t('app.clientSecret') })}
          </>
        )}
      </SettingsForm>
    </div>
  );
}

/** Optional two-way Slack bot app configuration for stand-ups, slash commands and async reminders. */
export function SlackBotSettings({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { t } = useTranslation('instance');
  return (
    <div className="space-y-4">
      <h3 className="font-medium">{t('chatBots.slack.title')}</h3>
      <p className="text-sm text-muted-foreground">{t('chatBots.slack.description')}</p>
      <p className="text-sm text-muted-foreground">
        <a
          className="text-brand-text underline underline-offset-4"
          href={APP_DOCS.SLACK_BOT}
          target="_blank"
          rel="noreferrer"
        >
          {t('chatBots.slack.guide')}
        </a>
      </p>
      <CopyValue label={t('chatBots.slack.commandsUrl')} value={view.botEndpoints.slackCommands} />
      <CopyValue label={t('chatBots.slack.interactionsUrl')} value={view.botEndpoints.slackInteractions} />
      <p className="text-sm text-muted-foreground">{t('chatBots.slack.scopesHint')}</p>
      <SettingsForm
        view={view}
        keys={['SLACK_SIGNING_SECRET', 'SLACK_BOT_TOKEN']}
        onSaved={onSaved}
      >
        {({ field }) => (
          <>
            {field('SLACK_SIGNING_SECRET', {
              label: t('chatBots.slack.signingSecret'),
              hint: t('chatBots.slack.signingSecretHint'),
            })}
            {field('SLACK_BOT_TOKEN', {
              label: t('chatBots.slack.botToken'),
              placeholder: 'xoxb-…',
              hint: t('chatBots.slack.botTokenHint'),
            })}
          </>
        )}
      </SettingsForm>
    </div>
  );
}

/** Optional two-way Microsoft Teams Bot Framework app configuration. */
export function TeamsBotSettings({
  view,
  onSaved,
}: {
  view: InstanceSettingsView;
  onSaved: (view: InstanceSettingsView) => void;
}) {
  const { t } = useTranslation('instance');
  return (
    <div className="space-y-4">
      <h3 className="font-medium">{t('chatBots.teams.title')}</h3>
      <p className="text-sm text-muted-foreground">{t('chatBots.teams.description')}</p>
      <p className="text-sm text-muted-foreground">
        <a
          className="text-brand-text underline underline-offset-4"
          href={APP_DOCS.TEAMS_BOT}
          target="_blank"
          rel="noreferrer"
        >
          {t('chatBots.teams.guide')}
        </a>
      </p>
      <CopyValue label={t('chatBots.teams.messagingEndpoint')} value={view.botEndpoints.teamsMessages} />
      <SettingsForm
        view={view}
        keys={['TEAMS_BOT_APP_ID', 'TEAMS_BOT_APP_PASSWORD', 'TEAMS_BOT_TENANT_ID']}
        onSaved={onSaved}
      >
        {({ field }) => (
          <>
            {field('TEAMS_BOT_APP_ID', { label: t('chatBots.teams.appId') })}
            {field('TEAMS_BOT_APP_PASSWORD', { label: t('chatBots.teams.appPassword') })}
            {field('TEAMS_BOT_TENANT_ID', {
              label: t('chatBots.teams.tenantId'),
              placeholder: 'botframework.com',
              hint: t('chatBots.teams.tenantIdHint'),
            })}
          </>
        )}
      </SettingsForm>
    </div>
  );
}

/** Where people open the app, which the server only takes from its environment. */
export function PublicAddress({ publicUrl }: { publicUrl: string }) {
  const { t } = useTranslation('instance');
  const mismatch = new URL(publicUrl).origin !== location.origin;
  return (
    <div className="space-y-4">
      <CopyValue label={t('publicAddress.label')} value={publicUrl} />
      <div className="space-y-1.5">
        <Label>{t('publicAddress.browserAddress')}</Label>
        <code className="block truncate rounded-md border bg-muted px-3 py-2 text-sm" title={location.origin}>
          {location.origin}
        </code>
      </div>
      {mismatch ? (
        <Alert>
          <TriangleAlert />
          <AlertDescription>
            {t('publicAddress.mismatch', { publicUrl, origin: location.origin })}
          </AlertDescription>
        </Alert>
      ) : (
        <p className="text-sm text-muted-foreground">{t('publicAddress.match')}</p>
      )}
      <p className="text-sm text-muted-foreground">{t('publicAddress.environmentOnly')}</p>
    </div>
  );
}

