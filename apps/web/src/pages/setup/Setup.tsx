import {
  signInProviderNames,
  trackerNames,
  type InstanceSettingsView,
  type SignInProvider,
  type TrackerProvider,
} from '@openscrum/shared';
import { Check, Minus } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '../../api.ts';
import { authClient } from '../../auth-client.ts';
import { currentLocale } from '../../i18n/index.ts';
import { Field, Form, Logo, NewPasswordField, newPasswordError, PageTitle } from '../../ui.tsx';
import { AppSettings, EmailSection, PublicAddress } from '../instance/sections.tsx';
import { checkYourEmail } from '../SignUp.tsx';
import type { SetupState } from './useSetupOpen.ts';

// The first run of an install: a short wizard, one step per screen. The first
// two steps (the setup code and the first account) are for someone who has no
// account yet. The rest are for that person once signed in, and each of them
// can be skipped and done later from the instance settings.

/** A page of the wizard. */
function SetupPage({
  step,
  title,
  description,
  children,
}: {
  step: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation('setup');
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 p-4">
      <div className="flex items-center gap-2 text-lg font-semibold">
        <Logo />
        {t('brand')}
      </div>
      <Card className="w-full max-w-xl">
        <CardHeader>
          <p className="text-sm text-muted-foreground">{step}</p>
          <PageTitle title={title} />
          <CardTitle>
            <h1>{title}</h1>
          </CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </CardHeader>
        <CardContent className="space-y-6">{children}</CardContent>
      </Card>
    </main>
  );
}

/** Step 1: the code the server printed in its log. */
function CodeStep({ onChecked }: { onChecked: (code: string) => void }) {
  const { t } = useTranslation('setup');
  const navigate = useNavigate();
  return (
    <SetupPage
      step={t('stepLabel', { number: 1, title: t('steps.code') })}
      title={t('code.title')}
      description={t('code.description')}
    >
      <p className="text-sm text-muted-foreground">
        <Trans
          t={t}
          i18nKey="code.intro"
          components={{ command: <code className="rounded bg-muted px-1.5 py-0.5" /> }}
        />
      </p>
      <Form
        submitLabel={t('continue', { ns: 'common' })}
        action={async ({ code = '' }) => {
          try {
            await api('POST', '/api/setup/code', { code });
          } catch (failure) {
            return (failure as Error).message;
          }
          onChecked(code);
          navigate('/setup/account');
        }}
      >
        <Field
          label={t('code.field')}
          name="code"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          required
        />
      </Form>
    </SetupPage>
  );
}

/** Step 2: the first account, and the organisation it owns. */
function AccountStep({ code, multiTenant }: { code: string; multiTenant: boolean }) {
  const { t } = useTranslation('setup');
  const navigate = useNavigate();
  return (
    <SetupPage
      step={t('stepLabel', { number: 2, title: t('steps.account') })}
      title={multiTenant ? t('account.operatorTitle') : t('account.title')}
      description={multiTenant ? t('account.operatorDescription') : t('account.description')}
    >
      <Form
        submitLabel={t('account.submit')}
        action={async ({ name = '', email = '', password = '', organisation = '' }) => {
          // The server checks the setup code as part of the ordinary sign-up.
          const { data, error } = await authClient.signUp.email({
            name,
            email,
            password,
            setupCode: code,
            // The emails to this account are written in the language this page is in.
            locale: currentLocale(),
            callbackURL: '/',
          } as Parameters<typeof authClient.signUp.email>[0]);
          if (error) return newPasswordError(error);
          // Where the server sends email, the address has to be confirmed before anything else.
          if (!data.token) {
            await checkYourEmail(navigate, email, '/sign-in');
            return;
          }
          if (!multiTenant) {
            // Slugs are not shown anywhere yet; the suffix just keeps them unique.
            const base = organisation.toLowerCase().replace(/[^a-z0-9]+/g, '-');
            const created = await authClient.organization.create({
              name: organisation,
              slug: `${base}-${crypto.randomUUID().slice(0, 8)}`,
            });
            // The account exists now, so the person is asked for the organisation again.
            if (created.error) {
              await navigate('/');
              return;
            }
          }
          await navigate('/setup/address');
        }}
      >
        <Field label={t('account.name')} name="name" autoComplete="name" required />
        <Field
          label={t('email', { ns: 'common' })}
          name="email"
          type="email"
          autoComplete="email"
          required
        />
        <NewPasswordField label={t('password', { ns: 'common' })} />
        {!multiTenant && (
          <Field
            label={t('account.organisation')}
            name="organisation"
            autoComplete="organization"
            required
          />
        )}
      </Form>
    </SetupPage>
  );
}

type Step = 'address' | 'email' | 'sign-in' | 'trackers' | 'done';
const ORDER: Step[] = ['address', 'email', 'sign-in', 'trackers', 'done'];
/** Where each step's short name is, under `steps` in the `setup` messages. */
const STEP_NAMES: Record<Step, string> = {
  address: 'address',
  email: 'email',
  'sign-in': 'signIn',
  trackers: 'trackers',
  done: 'done',
};

type Key = keyof InstanceSettingsView['settings'];
type State = 'set' | 'environment' | 'skipped';

/** Whether every one of these settings is set, and whether by the server's environment or in the app. */
const stateOf = ({ settings }: InstanceSettingsView, ...keys: Key[]): State => {
  const sources = keys.map((key) => settings[key].source);
  if (sources.some((source) => source === null)) return 'skipped';
  return sources.every((source) => source === 'environment') ? 'environment' : 'set';
};

/** What is set up and what is not. */
function statuses(view: InstanceSettingsView) {
  const email = view.settings.RESEND_API_KEY.source ? 'RESEND_API_KEY' : 'SMTP_URL';
  return {
    email: stateOf(view, email, 'EMAIL_FROM'),
    microsoft: stateOf(view, 'MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'),
    google: stateOf(view, 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'),
    linear: stateOf(view, 'LINEAR_CLIENT_ID', 'LINEAR_CLIENT_SECRET'),
    jira: stateOf(view, 'JIRA_CLIENT_ID', 'JIRA_CLIENT_SECRET'),
  };
}

/** The optional steps that the server's environment has already settled, which are not asked. */
function settledByEnvironment(view: InstanceSettingsView): Step[] {
  const status = statuses(view);
  const settled = (...states: State[]) => states.every((state) => state === 'environment');
  return ORDER.filter(
    (step) =>
      (step === 'email' && settled(status.email)) ||
      (step === 'sign-in' && settled(status.microsoft, status.google)) ||
      (step === 'trackers' && settled(status.linear, status.jira)),
  );
}

/** What was set up and what was skipped, each linking to where it can be changed. */
function Checklist({ view }: { view: InstanceSettingsView }) {
  const { t } = useTranslation('setup');
  const status = statuses(view);
  const items: { name: string; state: State; to: string }[] = [
    { name: t('steps.email'), state: status.email, to: '/instance#email' },
    { name: signInProviderNames.microsoft, state: status.microsoft, to: '/instance#sign-in' },
    { name: signInProviderNames.google, state: status.google, to: '/instance#sign-in' },
    { name: trackerNames.linear, state: status.linear, to: '/instance#trackers' },
    { name: trackerNames.jira, state: status.jira, to: '/instance#trackers' },
  ];
  return (
    <ul className="divide-y rounded-md border">
      {items.map(({ name, state, to }) => (
        <li key={name} className="flex items-center gap-3 px-4 py-3">
          {state === 'skipped' ? (
            <Minus aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <Check aria-hidden className="size-4 shrink-0" />
          )}
          <span className="min-w-0 flex-1">
            <span className="font-medium">{name}</span>
            <span className="block text-sm text-muted-foreground">
              {state === 'set' && t('checklist.set')}
              {state === 'environment' && t('checklist.environment')}
              {state === 'skipped' && t('checklist.skipped')}
            </span>
          </span>
          <Link className="shrink-0 text-sm text-brand-text underline underline-offset-4" to={to}>
            {state === 'skipped' ? t('checklist.setUp') : t('checklist.change')}
            <span className="sr-only"> {name}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The steps after the account, for the person who has just created it. */
function SettingsSteps({ step }: { step: Step }) {
  const { t } = useTranslation('setup');
  const navigate = useNavigate();
  const { data: session } = authClient.useSession();
  const [view, setView] = useState<InstanceSettingsView>();
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    api<InstanceSettingsView>('GET', '/api/instance/settings').then(setView, () => setDenied(true));
  }, []);

  // Only an instance administrator can change the settings, and for anyone else there is no wizard.
  if (denied) return <Navigate to="/" replace />;
  if (!view) return null;

  const steps = ORDER.filter((candidate) => !settledByEnvironment(view).includes(candidate));
  // A step the environment has settled is passed over, however it was reached.
  if (!steps.includes(step)) return <Navigate to={`/setup/${steps[0] ?? 'done'}`} replace />;
  const next = steps[steps.indexOf(step) + 1] ?? 'done';
  const label = t('stepLabel', {
    number: steps.indexOf(step) + 3,
    title: t(`steps.${STEP_NAMES[step]}`),
  });
  const status = statuses(view);
  const moveOn = (didSomething: boolean) => (
    <Button
      type="button"
      variant={didSomething ? 'default' : 'outline'}
      onClick={() => navigate(`/setup/${next}`)}
    >
      {didSomething ? t('continue', { ns: 'common' }) : t('notNow')}
    </Button>
  );

  if (step === 'address') {
    return (
      <SetupPage step={label} title={t('address.title')} description={t('address.description')}>
        <PublicAddress publicUrl={view.publicUrl} />
        {moveOn(true)}
      </SetupPage>
    );
  }

  if (step === 'email') {
    return (
      <SetupPage step={label} title={t('email.title')} description={t('email.description')}>
        <EmailSection view={view} onSaved={setView} />
        {moveOn(status.email !== 'skipped')}
      </SetupPage>
    );
  }

  if (step === 'sign-in') {
    return (
      <SetupPage step={label} title={t('signIn.title')} description={t('signIn.description')}>
        <div className="space-y-10">
          {(['microsoft', 'google'] as SignInProvider[]).map((provider) => (
            <AppSettings
              key={provider}
              name={signInProviderNames[provider]}
              prefix={provider.toUpperCase() as 'MICROSOFT' | 'GOOGLE'}
              redirects={view.redirectUrls[provider]}
              view={view}
              onSaved={setView}
            />
          ))}
        </div>
        {moveOn(status.microsoft !== 'skipped' || status.google !== 'skipped')}
      </SetupPage>
    );
  }

  if (step === 'trackers') {
    return (
      <SetupPage step={label} title={t('trackers.title')} description={t('trackers.description')}>
        <div className="space-y-10">
          {(['linear', 'jira'] as TrackerProvider[]).map((provider) => (
            <AppSettings
              key={provider}
              name={trackerNames[provider]}
              prefix={provider.toUpperCase() as 'LINEAR' | 'JIRA'}
              redirects={view.redirectUrls[provider]}
              view={view}
              onSaved={setView}
            />
          ))}
        </div>
        {moveOn(status.linear !== 'skipped' || status.jira !== 'skipped')}
      </SetupPage>
    );
  }

  // The hosted service's operator has no organisation to invite people to or plan in.
  const inOrganisation = Boolean(session?.session.activeOrganizationId);
  return (
    <SetupPage step={label} title={t('done.title')} description={t('done.description')}>
      <Checklist view={view} />
      <div className="flex flex-wrap gap-3">
        {inOrganisation ? (
          <>
            <Button asChild>
              <Link to="/team">{t('done.inviteTeam')}</Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/planning">{t('done.startPlanning')}</Link>
            </Button>
          </>
        ) : (
          <Button asChild>
            <Link to="/instance">{t('done.openInstanceSettings')}</Link>
          </Button>
        )}
      </div>
    </SetupPage>
  );
}

/**
 * The whole wizard, at /setup. While there are no accounts it is the setup
 * code and then the first account. Once the account exists those two steps
 * are gone for good, and the rest is for the instance administrator.
 */
export function Setup({ setup }: { setup: SetupState }) {
  const { step = 'code' } = useParams();
  // Kept in the page only, so reloading asks for the code again.
  const [code, setCode] = useState('');

  // Right after the account is made, the server may not have been asked again yet, so
  // the later steps are shown whatever it last said. They check for themselves who is asking.
  if (ORDER.includes(step as Step)) return <SettingsSteps step={step as Step} />;
  if (!setup.open) return <Navigate to="/" replace />;
  if (step === 'account' && code) return <AccountStep code={code} multiTenant={setup.multiTenant} />;
  if (step !== 'code') return <Navigate to="/setup" replace />;
  return <CodeStep onChecked={setCode} />;
}
