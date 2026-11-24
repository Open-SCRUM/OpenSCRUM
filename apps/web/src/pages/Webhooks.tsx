import {
  instanceWebhookEvents,
  webhookEvents,
  type WebhookDeliveryView,
  type WebhookView,
} from '@openscrum/shared';
import { Check, Copy } from 'lucide-react';
import { createContext, useContext, useEffect, useState, type FormEvent } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { api } from '../api.ts';
import { useFormat } from '../i18n/index.ts';
import { ConfirmButton, ErrorMessage, Field, Section } from '../ui.tsx';

/** A webhook of either kind: an organisation's, or one of the instance's, which hear of other events. */
type AnyWebhook = Omit<WebhookView, 'events'> & { events: string[] };

/** Whose webhooks these are: where they are managed, and what they can be told about. */
type Scope = { path: string; events: readonly string[] };
const scopes = {
  organisation: { path: '/api/webhooks', events: webhookEvents },
  instance: { path: '/api/instance/webhooks', events: instanceWebhookEvents },
} satisfies Record<string, Scope>;
const ScopeContext = createContext<Scope>(scopes.organisation);

/** A secret, shown once, with a button to copy it. */
function NewSecret({ secret, onDone }: { secret: string; onDone: () => void }) {
  const { t } = useTranslation('settings');
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3 rounded-lg border bg-card p-4">
      <p className="text-sm font-medium">
        {t('webhooks.copySecret')}
      </p>
      <code className="block rounded bg-muted px-3 py-2 text-sm break-all">{secret}</code>
      <div className="flex gap-2">
        <Button
          variant="outline"
          onClick={async () => {
            await navigator.clipboard?.writeText(secret).catch(() => undefined);
            setCopied(true);
          }}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? t('copied') : t('copy')}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {t('copiedIt')}
        </Button>
      </div>
    </div>
  );
}

/** The address and events of a webhook, to make one or to change one. */
function WebhookForm({
  webhook,
  onSaved,
  onCancel,
}: {
  webhook?: AnyWebhook;
  onSaved: (created?: { secret: string }) => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation('settings');
  const scope = useContext(ScopeContext);
  const [url, setUrl] = useState(webhook?.url ?? '');
  const [events, setEvents] = useState<string[]>(webhook?.events ?? [...scope.events]);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const body = { url, events, enabled: webhook?.enabled ?? true };
      if (webhook) {
        await api('PUT', `${scope.path}/${webhook.id}`, body);
        onSaved();
      } else {
        const created = await api<{ secret: string }>('POST', scope.path, body);
        setUrl('');
        onSaved(created);
      }
      setError(undefined);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setSaving(false);
  };

  return (
    <form className="max-w-lg space-y-4" onSubmit={submit}>
      <Field
        label={t('webhooks.address')}
        hint={t('webhooks.addressHint')}
        type="url"
        value={url}
        maxLength={2000}
        onChange={(event) => setUrl(event.target.value)}
      />
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('webhooks.events')}</legend>
        {scope.events.map((name) => (
          <label key={name} className="flex cursor-pointer items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={events.includes(name)}
              onCheckedChange={(checked) =>
                setEvents((current) =>
                  checked === true ? [...current, name] : current.filter((other) => other !== name),
                )
              }
            />
            <span>
              <code>{name}</code>
              <span className="text-muted-foreground"> — {t(`webhooks.eventNames.${name.replace('.', '_')}`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex gap-2">
        {url.trim() && events.length > 0 && (
          <Button type="submit" disabled={saving}>
            {webhook ? t('save') : t('webhooks.add')}
          </Button>
        )}
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            {t('cancel', { ns: 'common' })}
          </Button>
        )}
      </div>
    </form>
  );
}

/** A webhook's last deliveries, with buttons to send a test event and to send one again. */
function Deliveries({ webhook }: { webhook: AnyWebhook }) {
  const { t } = useTranslation('settings');
  const { path: base } = useContext(ScopeContext);
  const format = useFormat();
  const when = (time: string) => format.dateTime(time);
  // undefined while loading.
  const [deliveries, setDeliveries] = useState<WebhookDeliveryView[]>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const load = () =>
    api<WebhookDeliveryView[]>('GET', `${base}/${webhook.id}/deliveries`).then(
      setDeliveries,
      (failure: Error) => setError(failure.message),
    );
  useEffect(() => {
    void load();
  }, [webhook.id]);

  const send = async (action: string) => {
    setBusy(true);
    try {
      await api('POST', `${base}/${webhook.id}/${action}`);
      setError(undefined);
    } catch (failure) {
      setError((failure as Error).message);
    }
    await load();
    setBusy(false);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{t('webhooks.lastDeliveries')}</p>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => send('test')}>
          {t('webhooks.sendTest')}
        </Button>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      {deliveries && deliveries.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('webhooks.nothingSent')}</p>
      )}
      {deliveries && deliveries.length > 0 && (
        <ul className="divide-y overflow-hidden rounded-lg border bg-card">
          {deliveries.map((delivery) => (
            <li
              key={delivery.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2"
            >
              <div className="min-w-0 grow basis-64 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="text-sm">{delivery.event}</code>
                  <Badge variant={delivery.status === 'failed' ? 'destructive' : 'secondary'}>
                    {t(`webhooks.status.${delivery.status}`)}
                  </Badge>
                  {delivery.responseCode !== null && (
                    <Badge variant="outline">{delivery.responseCode}</Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {when(delivery.at)} · {t('webhooks.tries', { count: delivery.attempts })}
                  {delivery.nextAttemptAt && (
                    <> · {t('webhooks.nextTry', { when: when(delivery.nextAttemptAt) })}</>
                  )}
                </p>
                {delivery.error && <p className="text-xs wrap-anywhere text-destructive">{delivery.error}</p>}
              </div>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => send(`deliveries/${delivery.id}/redeliver`)}
              >
                {t('webhooks.redeliver')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One webhook, with what can be done to it. */
function WebhookItem({
  webhook,
  onChanged,
  onNewSecret,
}: {
  webhook: AnyWebhook;
  onChanged: () => void;
  onNewSecret: (secret: string) => void;
}) {
  const { t } = useTranslation('settings');
  const { path } = useContext(ScopeContext);
  const format = useFormat();
  const when = (time: string) => format.dateTime(time);
  const [editing, setEditing] = useState(false);
  const [showDeliveries, setShowDeliveries] = useState(false);
  const [error, setError] = useState<string>();

  const run = async (action: () => Promise<void>) => {
    try {
      await action();
      setError(undefined);
      onChanged();
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  return (
    <li className="space-y-3 px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 grow basis-64 space-y-2">
          <p className="font-medium wrap-anywhere">{webhook.url}</p>
          <div className="flex flex-wrap gap-1">
            {webhook.events.map((name) => (
              <Badge key={name} variant="secondary">
                {name}
              </Badge>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            <Trans
              t={t}
              i18nKey="webhooks.secretAndAdded"
              values={{ hint: `${webhook.secretHint}…`, when: when(webhook.createdAt) }}
              components={{ code: <code /> }}
            />
          </p>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox
            checked={webhook.enabled}
            onCheckedChange={(checked) =>
              run(async () => {
                await api('PUT', `${path}/${webhook.id}`, {
                  url: webhook.url,
                  events: webhook.events,
                  enabled: checked === true,
                });
              })
            }
          />
          {t('webhooks.enabled')}
        </label>
      </div>

      {webhook.disabledReason && (
        <ErrorMessage>{webhook.disabledReason}</ErrorMessage>
      )}
      {!webhook.disabledReason && webhook.failingSince && (
        <p className="text-sm text-destructive">
          {t('webhooks.failingSince', { when: when(webhook.failingSince) })}
        </p>
      )}
      <ErrorMessage>{error}</ErrorMessage>

      <div className="flex flex-wrap gap-1">
        <Button variant="ghost" size="sm" onClick={() => setEditing(!editing)}>
          {t('webhooks.edit')}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setShowDeliveries(!showDeliveries)}>
          {showDeliveries ? t('webhooks.hideDeliveries') : t('webhooks.deliveries')}
        </Button>
        <ConfirmButton
          title={t('webhooks.newSecretTitle')}
          description={t('webhooks.newSecretDescription')}
          confirmLabel={t('webhooks.newSecret')}
          onConfirm={() =>
            run(async () => {
              const made = await api<{ secret: string }>('POST', `${path}/${webhook.id}/secret`);
              onNewSecret(made.secret);
            })
          }
        >
          {t('webhooks.newSecret')}
        </ConfirmButton>
        <ConfirmButton
          tone="destructive"
          className="text-destructive"
          title={t('webhooks.deleteTitle')}
          description={t('webhooks.deleteDescription')}
          confirmLabel={t('delete')}
          onConfirm={() => run(() => api('DELETE', `${path}/${webhook.id}`))}
        >
          {t('delete')}
        </ConfirmButton>
      </div>

      {editing && (
        <WebhookForm
          webhook={webhook}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            onChanged();
          }}
        />
      )}
      {showDeliveries && <Deliveries webhook={webhook} />}
    </li>
  );
}

/**
 * Where owners and admins make and manage the organisation's webhooks, or
 * instance administrators the instance's, which hear of new organisations and
 * accounts. Shown to nobody else.
 */
export function Webhooks({ of = 'organisation' }: { of?: keyof typeof scopes }) {
  const { t } = useTranslation(['settings', 'instance']);
  const scope = scopes[of];
  const [webhooks, setWebhooks] = useState<AnyWebhook[]>();
  const [secret, setSecret] = useState<string>();

  const load = () => api<AnyWebhook[]>('GET', scope.path).then(setWebhooks, () => undefined);
  useEffect(() => {
    void load();
  }, [scope.path]);

  if (!webhooks) return null;

  return (
    <ScopeContext.Provider value={scope}>
      <Section
        title={of === 'instance' ? t('instance:settings.webhooks.title') : t('webhooks.title')}
        description={of === 'instance' ? t('instance:settings.webhooks.description') : t('webhooks.description')}
      >
        <div className="space-y-6">
          {secret && <NewSecret secret={secret} onDone={() => setSecret(undefined)} />}
          {webhooks.length > 0 && (
            <ul className="divide-y overflow-hidden rounded-lg border bg-card">
              {webhooks.map((webhook) => (
                <WebhookItem key={webhook.id} webhook={webhook} onChanged={load} onNewSecret={setSecret} />
              ))}
            </ul>
          )}
          <WebhookForm
            onSaved={(created) => {
              if (created) setSecret(created.secret);
              void load();
            }}
          />
        </div>
      </Section>
    </ScopeContext.Provider>
  );
}
