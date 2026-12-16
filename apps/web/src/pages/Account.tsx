import { LOCALES } from '@openscrum/shared';
import { Download, MonitorDown } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api } from '../api.ts';
import { authClient } from '../auth-client.ts';
import { SourceLink } from '../components/SourceLink.tsx';
import { isLocale, localeNames, localesToReview, useLocale } from '../i18n/index.ts';
import {
  DESKTOP_DOWNLOAD_URL,
  isDesktopApp,
  notifyDesktop,
  setDesktopNotificationPrefs,
  switchDesktopServer,
  useDesktopNotificationPrefs,
} from '../lib/desktop.ts';
import { setTheme, useTheme } from '../theme.ts';
import { ShortcutsSwitch } from './meeting/ShortcutsSwitch.tsx';
import { AuthPage, Button, ErrorMessage, PageHeader, Section, Sections } from '../ui.tsx';
import { ApiTokens } from './ApiTokens.tsx';

/** Where someone belongs, and what they may do about it, as the server describes it. */
type Account = {
  hasPassword: boolean;
  organisations: {
    organizationId: string;
    name: string;
    role: string;
    canLeave: boolean;
    blocksDeletion: boolean;
    canDelete: boolean;
  }[];
};

/**
 * A button that opens a confirmation which cannot be undone, and can ask for
 * one thing before it goes ahead: a password, or the name of what is being
 * deleted. The dialog stays open to show the reason if the action is refused.
 */
function Confirm({
  trigger,
  title,
  description,
  confirmLabel,
  input,
  onConfirm,
}: {
  trigger: ReactNode;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  /** What to ask for. `matches` is the only answer that is accepted, if there is one. */
  input?: { label: string; type?: 'password'; matches?: string };
  /** Returns a message if it did not work. */
  onConfirm: (answer: string) => Promise<string | undefined>;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const ready = !input || (input.matches === undefined ? answer !== '' : answer === input.matches);

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setAnswer('');
        setError(undefined);
      }}
    >
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!ready) return;
            setPending(true);
            const failure = await onConfirm(answer);
            setPending(false);
            setError(failure);
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          {input && (
            <div className="space-y-2">
              <Label htmlFor={id}>{input.label}</Label>
              <Input
                id={id}
                type={input.type}
                value={answer}
                autoComplete="off"
                onChange={(event) => setAnswer(event.target.value)}
              />
            </div>
          )}
          <ErrorMessage>{error}</ErrorMessage>
          <AlertDialogFooter>
            <AlertDialogCancel type="button">{t('cancel')}</AlertDialogCancel>
            {/* Shown only once it can be used, rather than greyed out before. */}
            {ready && (
              <Button type="submit" variant="destructive" disabled={pending}>
                {confirmLabel}
              </Button>
            )}
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * The language OpenSCRUM is shown in. It changes at once; it is also saved on
 * the account, so that it follows the person to other devices and is the one
 * the emails to them are written in.
 */
function Language() {
  const { t } = useTranslation('account');
  const { locale, setLocale } = useLocale();
  const id = useId();
  const [error, setError] = useState<string>();

  return (
    <Section title={t('language.title')} description={t('language.description')}>
      <div className="max-w-md space-y-2">
        <Label htmlFor={id}>{t('language.label')}</Label>
        <NativeSelect
          id={id}
          value={locale}
          onChange={async (event) => {
            const chosen = event.target.value;
            if (!isLocale(chosen)) return;
            setError(undefined);
            await setLocale(chosen);
            const { error: failure } = await authClient.updateUser({ locale: chosen });
            if (failure) setError(t('language.saveFailed'));
          }}
        >
          {LOCALES.map((option) => (
            <NativeSelectOption key={option} value={option}>
              {localesToReview.includes(option)
                ? `${localeNames[option]} (${t('language.needsReview')})`
                : localeNames[option]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <ErrorMessage>{error}</ErrorMessage>
      </div>
    </Section>
  );
}

/**
 * Each person's own choice between the dark and light themes. It is kept in
 * this browser only; the account menu switches it too.
 */
function Theme() {
  const { t } = useTranslation('settings');
  const theme = useTheme();

  return (
    <Section title={t('theme.title')} description={t('theme.description')}>
      <div className="flex gap-2" role="group" aria-label={t('theme.label')}>
        {(['dark', 'light'] as const).map((option) => (
          <Button
            key={option}
            variant={theme === option ? 'default' : 'outline'}
            aria-pressed={theme === option}
            onClick={() => setTheme(option)}
          >
            {t(`theme.${option}`)}
          </Button>
        ))}
      </div>
    </Section>
  );
}

/**
 * Whether single keys act in meetings (see useShortcuts), which someone may
 * need off (WCAG 2.1.4). Kept in this browser only, like the theme.
 */
function Shortcuts() {
  const { t } = useTranslation('settings');

  return (
    <Section title={t('shortcuts.title')} description={t('shortcuts.description')}>
      <ShortcutsSwitch />
    </Section>
  );
}

/**
 * Native desktop notifications and server switching when running inside the
 * Tauri desktop app, or a link to download the desktop app when in a browser.
 */
function DesktopSettings() {
  const { t } = useTranslation('account');
  const prefs = useDesktopNotificationPrefs();

  if (!isDesktopApp()) {
    return (
      <Section
        title={t('desktop.download.title')}
        description={t('desktop.download.description')}
      >
        <Button variant="outline" asChild>
          <a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer">
            <MonitorDown />
            {t('desktop.download.button')}
          </a>
        </Button>
      </Section>
    );
  }

  return (
    <>
      <Section
        title={t('desktop.notifications.title')}
        description={t('desktop.notifications.description')}
      >
        <div className="space-y-4">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <Checkbox
              checked={prefs.enabled}
              onCheckedChange={(checked) => setDesktopNotificationPrefs({ enabled: checked === true })}
            />
            <span>{t('desktop.notifications.enable')}</span>
          </label>
          {prefs.enabled && (
            <div className="space-y-3 pl-6">
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={prefs.meetingStarted}
                  onCheckedChange={(checked) =>
                    setDesktopNotificationPrefs({ meetingStarted: checked === true })
                  }
                />
                <span>{t('desktop.notifications.meetingStarted')}</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={prefs.asyncClosingSoon}
                  onCheckedChange={(checked) =>
                    setDesktopNotificationPrefs({ asyncClosingSoon: checked === true })
                  }
                />
                <span>{t('desktop.notifications.asyncClosingSoon')}</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={prefs.yourTurn}
                  onCheckedChange={(checked) =>
                    setDesktopNotificationPrefs({ yourTurn: checked === true })
                  }
                />
                <span>{t('desktop.notifications.yourTurn')}</span>
              </label>
              <div className="pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void notifyDesktop('test', {
                      title: t('desktop.notifications.testTitle'),
                      body: t('desktop.notifications.testBody'),
                    })
                  }
                >
                  {t('desktop.notifications.sendTest')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </Section>

      <Section
        title={t('desktop.server.title')}
        description={t('desktop.server.description', { host: window.location.host })}
      >
        <Button type="button" variant="outline" onClick={() => void switchDesktopServer()}>
          {t('desktop.server.switch')}
        </Button>
      </Section>
    </>
  );
}

/**
 * What someone can do with their own account: choose how OpenSCRUM looks and
 * speaks to them, download their data, leave an
 * organisation, or delete the account. Inside the app it fills the page; with
 * `standalone` it sits on its own, for someone who is not in an organisation.
 */
export function Account({ standalone = false }: { standalone?: boolean }) {
  const { t } = useTranslation('account');
  const { data: session } = authClient.useSession();
  const user = session?.user;
  const [account, setAccount] = useState<Account>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<Account>('GET', '/api/account').then(setAccount, (failure: Error) =>
      setError(failure.message),
    );
  }, []);

  /** Back to the start, which picks up the organisations that are left. */
  const startAgain = () => window.location.assign('/');

  /** Runs a change, then reloads the app; resolves with a message only if it failed. */
  const change = async (request: Promise<{ error: { message?: string } | null }>) => {
    const { error: failure } = await request;
    if (failure) return failure.message ?? t('somethingWentWrong', { ns: 'common' });
    startAgain();
  };

  if (!account || !user) return <ErrorMessage>{error}</ErrorMessage>;

  const sections = (
    <>
      <Sections>
        <Language />

        <Theme />

        <Shortcuts />

        <DesktopSettings />

        <Section title={t('data.title')} description={t('data.description')}>
          <Button variant="outline" asChild>
            <a href="/api/account/export" download>
              <Download />
              {t('data.download')}
            </a>
          </Button>
        </Section>

        {account.organisations.length > 0 && (
          <Section title={t('organisations.title')} description={t('organisations.description')}>
            <ul className="divide-y overflow-hidden rounded-lg border bg-card">
              {account.organisations.map((organisation) => (
                <li
                  key={organisation.organizationId}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3"
                >
                  <div className="flex min-w-0 grow basis-64 items-center gap-3">
                    <p className="font-medium wrap-anywhere">{organisation.name}</p>
                    <Badge variant="secondary">
                      {t(`organisations.roles.${organisation.role}`, {
                        defaultValue: organisation.role,
                      })}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1">
                    {organisation.canLeave && (
                      <Confirm
                        trigger={
                          <Button variant="ghost" size="sm" className="text-destructive">
                            {t('organisations.leave')}
                          </Button>
                        }
                        title={t('organisations.leaveTitle', { name: organisation.name })}
                        description={t('organisations.leaveDescription')}
                        confirmLabel={t('organisations.leave')}
                        onConfirm={() =>
                          change(
                            authClient.organization.leave({
                              organizationId: organisation.organizationId,
                            }),
                          )
                        }
                      />
                    )}
                    {organisation.canDelete && (
                      <Confirm
                        trigger={
                          <Button variant="ghost" size="sm" className="text-destructive">
                            {t('organisations.delete')}
                          </Button>
                        }
                        title={t('organisations.deleteTitle', { name: organisation.name })}
                        description={t('organisations.deleteDescription')}
                        confirmLabel={t('organisations.delete')}
                        input={{
                          label: t('organisations.deleteConfirm', { name: organisation.name }),
                          matches: organisation.name,
                        }}
                        onConfirm={() =>
                          change(
                            authClient.organization.delete({
                              organizationId: organisation.organizationId,
                            }),
                          )
                        }
                      />
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {account.organisations.length > 0 && <ApiTokens />}

        <Section title={t('deleteAccount.title')} description={t('deleteAccount.description')}>
          <Confirm
            trigger={<Button variant="destructive">{t('deleteAccount.button')}</Button>}
            title={t('deleteAccount.dialogTitle')}
            description={
              account.hasPassword
                ? t('deleteAccount.withPassword')
                : t('deleteAccount.withoutPassword')
            }
            confirmLabel={t('deleteAccount.button')}
            input={
              account.hasPassword
                ? { label: t('password', { ns: 'common' }), type: 'password' }
                : undefined
            }
            onConfirm={async (password) => {
              try {
                await api('POST', '/api/auth/delete-user', password ? { password } : {});
              } catch (failure) {
                return (failure as Error).message;
              }
              window.location.assign('/sign-in');
            }}
          />
        </Section>
      </Sections>
    </>
  );

  if (!standalone) {
    return (
      <>
        <PageHeader title={t('title')} description={`${user.name} · ${user.email}`} />
        {sections}
      </>
    );
  }
  return (
    <AuthPage title={t('title')} description={`${user.name} · ${user.email}`}>
      {sections}
      <Link className="block text-sm text-brand-text underline underline-offset-4" to="/">
        {t('back', { ns: 'common' })}
      </Link>
      {/* There is no account menu here to find it in. */}
      <SourceLink />
    </AuthPage>
  );
}
