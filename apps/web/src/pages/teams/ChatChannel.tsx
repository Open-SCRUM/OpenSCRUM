import {
  CHAT_MESSAGES,
  CHAT_PROVIDERS,
  chatProviderNames,
  LOCALES,
  type ChatChannelInput,
  type ChatChannelView,
  type ChatMessageKind,
  type ChatProvider,
  type ChatTestResult,
  type Locale,
} from '@openscrum/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { api, errorMessage } from '../../api.ts';
import { currentLocale, localeNames, useFormat } from '../../i18n/index.ts';
import { Button, ConfirmButton, ErrorMessage, Field, Section } from '../../ui.tsx';

const allOn: Record<ChatMessageKind, boolean> = { started: true, closingSoon: true, ended: true };

/** The form, once the team's channel (or that it has none) has loaded. */
function ChannelForm({
  teamId,
  channel,
  onChange,
}: {
  teamId: string;
  channel: ChatChannelView | null;
  onChange: (channel: ChatChannelView | null) => void;
}) {
  const { t } = useTranslation('team');
  const format = useFormat();
  const ids = { provider: useId(), locale: useId() };
  const [provider, setProvider] = useState<ChatProvider>(channel?.provider ?? 'slack');
  const [url, setUrl] = useState('');
  const [locale, setLocale] = useState<Locale>(channel?.locale ?? currentLocale());
  const [messages, setMessages] = useState(channel?.messages ?? allOn);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState<ChatTestResult>();

  // A new address is needed to connect, and for another provider than the saved one.
  const needsUrl = !channel || channel.provider !== provider;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setSaved(false);
    setTested(undefined);
    const body: ChatChannelInput = { provider, locale, messages, ...(url.trim() && { url: url.trim() }) };
    try {
      onChange(await api<ChatChannelView>('PUT', `/api/teams/${teamId}/chat`, body));
      setUrl('');
      setError(undefined);
      setSaved(true);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setBusy(false);
  };

  const sendTest = async () => {
    setBusy(true);
    setTested(undefined);
    try {
      setTested(await api<ChatTestResult>('POST', `/api/teams/${teamId}/chat/test`));
      setError(undefined);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setBusy(false);
  };

  const disconnect = async () => {
    const failure = await errorMessage(api('DELETE', `/api/teams/${teamId}/chat`));
    setError(failure);
    if (!failure) onChange(null);
  };

  return (
    <form className="max-w-lg space-y-4" onSubmit={save}>
      {channel && (
        <p className="text-sm">
          {t('chat.connectedTo', { name: chatProviderNames[channel.provider], hint: channel.urlHint })}
        </p>
      )}
      {channel?.failingSince && (
        <p className="text-sm text-destructive">
          {t('chat.failing', { when: format.dateTime(channel.failingSince), error: channel.lastError ?? '' })}
        </p>
      )}

      <div className="space-y-2">
        <Label htmlFor={ids.provider}>{t('chat.provider')}</Label>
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
        label={needsUrl ? t('chat.address') : t('chat.newAddress')}
        hint={t(provider === 'slack' ? 'chat.addressHintSlack' : 'chat.addressHintTeams')}
        type="url"
        value={url}
        maxLength={2000}
        onChange={(event) => setUrl(event.target.value)}
      />

      <div className="space-y-2">
        <Label htmlFor={ids.locale}>{t('chat.language')}</Label>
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
        <legend className="text-sm font-medium">{t('chat.messages')}</legend>
        {CHAT_MESSAGES.map((kind) => (
          <label key={kind} className="flex cursor-pointer items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={messages[kind]}
              onCheckedChange={(checked) => setMessages((current) => ({ ...current, [kind]: checked === true }))}
            />
            <span>{t(`chat.kinds.${kind}`)}</span>
          </label>
        ))}
      </fieldset>

      <ErrorMessage>{error}</ErrorMessage>
      {tested && (
        <p className={tested.delivered ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}>
          {tested.delivered ? t('chat.testSent') : t('chat.testFailed', { error: tested.error ?? '' })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={busy || (needsUrl && !url.trim())}>
          {channel ? t('chat.save') : t('chat.connect')}
        </Button>
        {channel && (
          <Button type="button" variant="outline" disabled={busy} onClick={sendTest}>
            {t('chat.sendTest')}
          </Button>
        )}
        {channel && (
          <ConfirmButton
            title={t('chat.disconnectTitle')}
            description={t('chat.disconnectDescription')}
            confirmLabel={t('chat.disconnect')}
            tone="destructive"
            onConfirm={disconnect}
          >
            {t('chat.disconnect')}
          </ConfirmButton>
        )}
        {saved && <span className="text-sm text-muted-foreground">{t('chat.saved')}</span>}
      </div>
    </form>
  );
}

/**
 * The Slack or Microsoft Teams channel a team's meetings are announced in.
 * Only shown on the team's settings, which only owners, admins and the team's
 * admins reach.
 */
export function ChatChannel({ teamId }: { teamId: string }) {
  const { t } = useTranslation('team');
  const [channel, setChannel] = useState<ChatChannelView | null>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<ChatChannelView | null>('GET', `/api/teams/${teamId}/chat`).then(setChannel, (failure: Error) =>
      setError(failure.message),
    );
  }, [teamId]);

  return (
    <Section title={t('chat.title')} description={t('chat.description')}>
      <ErrorMessage>{error}</ErrorMessage>
      {channel !== undefined && <ChannelForm teamId={teamId} channel={channel} onChange={setChannel} />}
    </Section>
  );
}
