import {
  CHAT_PROVIDERS,
  chatProviderNames,
  LOCALES,
  type ChatBotInput,
  type ChatBotPromptResult,
  type ChatBotStatusView,
  type ChatBotView,
  type ChatProvider,
  type Locale,
} from '@openscrum/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { api, errorMessage } from '../../api.ts';
import { currentLocale, localeNames } from '../../i18n/index.ts';
import { Button, ConfirmButton, ErrorMessage, Field, Section } from '../../ui.tsx';

function defaultTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function ChatBotForm({
  teamId,
  status,
  onChange,
}: {
  teamId: string;
  status: ChatBotStatusView;
  onChange: (next: ChatBotView | null) => void;
}) {
  const { t } = useTranslation('team');
  const { bot, available, standups } = status;
  const ids = {
    provider: useId(),
    locale: useId(),
    standup: useId(),
    weekdays: useId(),
    summary: useId(),
    nudges: useId(),
    clearToken: useId(),
  };

  const [provider, setProvider] = useState<ChatProvider>(bot?.provider ?? 'slack');
  const [channelId, setChannelId] = useState(bot?.channelId ?? '');
  const [externalTeamId, setExternalTeamId] = useState(bot?.externalTeamId ?? '');
  const [serviceUrl, setServiceUrl] = useState(bot?.serviceUrl ?? '');
  const [botToken, setBotToken] = useState('');
  const [clearBotToken, setClearBotToken] = useState(false);
  const [locale, setLocale] = useState<Locale>(bot?.locale ?? currentLocale());
  const [standupId, setStandupId] = useState<string>(bot?.standupId ?? '');
  const [standupPromptTime, setStandupPromptTime] = useState(bot?.standupPromptTime ?? '');
  const [standupPromptTimeZone, setStandupPromptTimeZone] = useState(
    bot?.standupPromptTimeZone ?? defaultTimeZone(),
  );
  const [standupPromptWeekdaysOnly, setStandupPromptWeekdaysOnly] = useState(
    bot?.standupPromptWeekdaysOnly ?? true,
  );
  const [standupPostSummary, setStandupPostSummary] = useState(bot?.standupPostSummary ?? true);
  const [asyncNudges, setAsyncNudges] = useState(bot?.asyncNudges ?? true);

  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [promptResult, setPromptResult] = useState<ChatBotPromptResult>();

  const providerReady = available[provider];

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setSaved(false);
    setPromptResult(undefined);
    const body: ChatBotInput = {
      provider,
      channelId: channelId.trim(),
      externalTeamId: externalTeamId.trim() || null,
      serviceUrl: provider === 'teams' ? serviceUrl.trim() || null : null,
      ...(provider === 'slack' && botToken.trim() ? { botToken: botToken.trim() } : {}),
      ...(provider === 'slack' && clearBotToken ? { clearBotToken: true } : {}),
      locale,
      standupId: standupId || null,
      standupPromptTime: standupPromptTime.trim() || null,
      standupPromptTimeZone: standupPromptTimeZone.trim() || 'UTC',
      standupPromptWeekdaysOnly,
      standupPostSummary,
      asyncNudges,
    };
    try {
      const next = await api<ChatBotView>('PUT', `/api/teams/${teamId}/chat-bot`, body);
      onChange(next);
      setBotToken('');
      setClearBotToken(false);
      setError(undefined);
      setSaved(true);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setBusy(false);
  };

  const sendPromptNow = async () => {
    setBusy(true);
    setPromptResult(undefined);
    try {
      setPromptResult(
        await api<ChatBotPromptResult>('POST', `/api/teams/${teamId}/chat-bot/standup-prompt`),
      );
      setError(undefined);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setBusy(false);
  };

  const disconnect = async () => {
    const failure = await errorMessage(api('DELETE', `/api/teams/${teamId}/chat-bot`));
    setError(failure);
    if (!failure) onChange(null);
  };

  return (
    <form className="max-w-lg space-y-4" onSubmit={save}>
      {bot && (
        <p className="text-sm">
          {t('chatBot.connectedTo', {
            name: chatProviderNames[bot.provider],
            channel: bot.channelId,
          })}
        </p>
      )}
      {!providerReady && (
        <Alert>
          <AlertDescription>
            {t('chatBot.notConfiguredOnInstance', { name: chatProviderNames[provider] })}
          </AlertDescription>
        </Alert>
      )}

      <div className="space-y-2">
        <Label htmlFor={ids.provider}>{t('chatBot.provider')}</Label>
        <NativeSelect
          id={ids.provider}
          className="w-full"
          value={provider}
          onChange={(event) => setProvider(event.target.value as ChatProvider)}
        >
          {CHAT_PROVIDERS.map((option) => (
            <option key={option} value={option}>
              {chatProviderNames[option]}
            </option>
          ))}
        </NativeSelect>
      </div>

      <Field
        label={t('chatBot.channelId')}
        hint={t(provider === 'slack' ? 'chatBot.channelIdHintSlack' : 'chatBot.channelIdHintTeams')}
        value={channelId}
        maxLength={200}
        onChange={(event) => setChannelId(event.target.value)}
      />

      <Field
        label={t(provider === 'slack' ? 'chatBot.workspaceIdSlack' : 'chatBot.tenantIdTeams')}
        hint={t(provider === 'slack' ? 'chatBot.workspaceIdHintSlack' : 'chatBot.tenantIdHintTeams')}
        value={externalTeamId}
        maxLength={200}
        onChange={(event) => setExternalTeamId(event.target.value)}
      />

      {provider === 'teams' && (
        <Field
          label={t('chatBot.serviceUrl')}
          hint={t('chatBot.serviceUrlHint')}
          type="url"
          value={serviceUrl}
          maxLength={500}
          onChange={(event) => setServiceUrl(event.target.value)}
        />
      )}

      {provider === 'slack' && (
        <div className="space-y-2">
          <Field
            label={
              bot?.hasCustomBotToken
                ? t('chatBot.customBotTokenReplace', { hint: bot.botTokenHint ?? '' })
                : t('chatBot.customBotToken')
            }
            hint={t('chatBot.customBotTokenHint')}
            type="password"
            value={botToken}
            maxLength={500}
            disabled={clearBotToken}
            onChange={(event) => setBotToken(event.target.value)}
          />
          {bot?.hasCustomBotToken && (
            <label htmlFor={ids.clearToken} className="flex cursor-pointer items-start gap-2 text-sm">
              <Checkbox
                id={ids.clearToken}
                className="mt-0.5"
                checked={clearBotToken}
                onCheckedChange={(checked) => {
                  setClearBotToken(checked === true);
                  if (checked === true) setBotToken('');
                }}
              />
              <span>{t('chatBot.clearCustomBotToken')}</span>
            </label>
          )}
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor={ids.standup}>{t('chatBot.standup')}</Label>
        <NativeSelect
          id={ids.standup}
          className="w-full"
          value={standupId}
          onChange={(event) => setStandupId(event.target.value)}
        >
          <option value="">{t('chatBot.standupAuto')}</option>
          {standups.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </NativeSelect>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={t('chatBot.promptTime')}
          hint={t('chatBot.promptTimeHint')}
          type="time"
          value={standupPromptTime}
          onChange={(event) => setStandupPromptTime(event.target.value)}
        />
        <Field
          label={t('chatBot.promptTimeZone')}
          hint={t('chatBot.promptTimeZoneHint')}
          value={standupPromptTimeZone}
          maxLength={100}
          onChange={(event) => setStandupPromptTimeZone(event.target.value)}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor={ids.locale}>{t('chatBot.language')}</Label>
        <NativeSelect
          id={ids.locale}
          className="w-full"
          value={locale}
          onChange={(event) => setLocale(event.target.value as Locale)}
        >
          {LOCALES.map((option) => (
            <option key={option} value={option}>
              {localeNames[option]}
            </option>
          ))}
        </NativeSelect>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('chatBot.options')}</legend>
        <label htmlFor={ids.weekdays} className="flex cursor-pointer items-start gap-2 text-sm">
          <Checkbox
            id={ids.weekdays}
            className="mt-0.5"
            checked={standupPromptWeekdaysOnly}
            onCheckedChange={(checked) => setStandupPromptWeekdaysOnly(checked === true)}
          />
          <span>{t('chatBot.weekdaysOnly')}</span>
        </label>
        <label htmlFor={ids.summary} className="flex cursor-pointer items-start gap-2 text-sm">
          <Checkbox
            id={ids.summary}
            className="mt-0.5"
            checked={standupPostSummary}
            onCheckedChange={(checked) => setStandupPostSummary(checked === true)}
          />
          <span>{t('chatBot.postSummary')}</span>
        </label>
        <label htmlFor={ids.nudges} className="flex cursor-pointer items-start gap-2 text-sm">
          <Checkbox
            id={ids.nudges}
            className="mt-0.5"
            checked={asyncNudges}
            onCheckedChange={(checked) => setAsyncNudges(checked === true)}
          />
          <span>{t('chatBot.asyncNudges')}</span>
        </label>
      </fieldset>

      <ErrorMessage>{error}</ErrorMessage>
      {promptResult && (
        <p className={promptResult.sent ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}>
          {promptResult.sent
            ? t('chatBot.promptSent')
            : t('chatBot.promptFailed', { error: promptResult.error ?? '' })}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={busy || !channelId.trim()}>
          {bot ? t('chatBot.save') : t('chatBot.connect')}
        </Button>
        {bot && (
          <Button type="button" variant="outline" disabled={busy} onClick={sendPromptNow}>
            {t('chatBot.sendPromptNow')}
          </Button>
        )}
        {bot && (
          <ConfirmButton
            title={t('chatBot.disconnectTitle')}
            description={t('chatBot.disconnectDescription')}
            confirmLabel={t('chatBot.disconnect')}
            tone="destructive"
            onConfirm={disconnect}
          >
            {t('chatBot.disconnect')}
          </ConfirmButton>
        )}
        {saved && <span className="text-sm text-muted-foreground">{t('chatBot.saved')}</span>}
      </div>
    </form>
  );
}

/**
 * Two-way Slack or Microsoft Teams bot link for daily stand-ups in chat,
 * `/openscrum start` slash commands and targeted async reminders.
 */
export function ChatBot({ teamId }: { teamId: string }) {
  const { t } = useTranslation('team');
  const [status, setStatus] = useState<ChatBotStatusView>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<ChatBotStatusView>('GET', `/api/teams/${teamId}/chat-bot`).then(
      setStatus,
      (failure: Error) => setError(failure.message),
    );
  }, [teamId]);

  return (
    <Section title={t('chatBot.title')} description={t('chatBot.description')}>
      <ErrorMessage>{error}</ErrorMessage>
      {status && (
        <ChatBotForm
          teamId={teamId}
          status={status}
          onChange={(bot) => setStatus((current) => (current ? { ...current, bot } : current))}
        />
      )}
    </Section>
  );
}
