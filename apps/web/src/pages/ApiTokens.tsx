import { Check, Copy } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api } from '../api.ts';
import { useFormat } from '../i18n/index.ts';
import { ErrorMessage, Field, Section } from '../ui.tsx';

type ApiToken = {
  id: string;
  name: string;
  scope: 'read' | 'write';
  /** The start of the token, so that it can be recognised. */
  hint: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  /** Only in the list owners and admins see. */
  ownerName?: string;
};

/** The choices for when a token expires: the number of days, and the message that names it. */
const EXPIRIES = [
  { days: '', label: 'never' },
  { days: '30', label: 'in30Days' },
  { days: '90', label: 'in90Days' },
  { days: '365', label: 'inAYear' },
] as const;

/** The expiry a new token starts with: 90 days. */
const SUGGESTED_EXPIRY: (typeof EXPIRIES)[number]['days'] = '90';

/** A button that revokes a token once the person has confirmed it. */
function Revoke({ token, onRevoked }: { token: ApiToken; onRevoked: () => void }) {
  const { t } = useTranslation('settings');
  const [error, setError] = useState<string>();
  return (
    <AlertDialog onOpenChange={() => setError(undefined)}>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="sm" className="text-destructive">
          {t('revoke')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('apiTokens.revokeTitle', { name: token.name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('apiTokens.revokeDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ErrorMessage>{error}</ErrorMessage>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('cancel', { ns: 'common' })}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={async (event) => {
              // Stay open to show why if it did not work.
              event.preventDefault();
              try {
                await api('DELETE', `/api/api-tokens/${token.id}`);
                onRevoked();
              } catch (failure) {
                setError((failure as Error).message);
              }
            }}
          >
            {t('revoke')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A list of tokens with what each can do and when it was last used. */
function TokenList({
  tokens,
  onRevoked,
}: {
  tokens: ApiToken[];
  onRevoked: () => void;
}) {
  const { t } = useTranslation('settings');
  const format = useFormat();
  const when = (time: string) => format.dateTime(time);
  return (
    <ul className="divide-y overflow-hidden rounded-lg border bg-card">
      {tokens.map((token) => {
        const expired = token.expiresAt !== null && new Date(token.expiresAt) <= new Date();
        return (
          <li
            key={token.id}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3"
          >
            <div className="min-w-0 grow basis-64 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium wrap-anywhere">{token.name}</p>
                <Badge variant="secondary">{t(`apiTokens.scopes.${token.scope}`)}</Badge>
                {expired && <Badge variant="outline">{t('apiTokens.expired')}</Badge>}
              </div>
              <p className="text-sm text-muted-foreground">
                {token.ownerName && <>{token.ownerName} · </>}
                <code>{token.hint}…</code> ·{' '}
                {token.lastUsedAt ? t('apiTokens.lastUsed', { when: when(token.lastUsedAt) }) : t('apiTokens.neverUsed')}
                {token.expiresAt && !expired && <> · {t('apiTokens.expires', { when: when(token.expiresAt) })}</>}
              </p>
            </div>
            <Revoke token={token} onRevoked={onRevoked} />
          </li>
        );
      })}
    </ul>
  );
}

/** The new token, shown once, with a button to copy it. */
function NewToken({ token, onDone }: { token: string; onDone: () => void }) {
  const { t } = useTranslation('settings');
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3 rounded-lg border bg-card p-4">
      <p className="text-sm font-medium">{t('apiTokens.copyToken')}</p>
      <code className="block rounded bg-muted px-3 py-2 text-sm break-all">{token}</code>
      <div className="flex gap-2">
        <Button
          variant="outline"
          onClick={async () => {
            await navigator.clipboard?.writeText(token).catch(() => undefined);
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

/**
 * Makes a token. Returns what is needed to show it, and tells the caller to
 * reload the list afterwards.
 */
function NewTokenForm({ onCreated }: { onCreated: (token: string) => void }) {
  const { t } = useTranslation('settings');
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('read');
  // A token that expires stops working by itself once it is forgotten, so one is suggested.
  const [expiry, setExpiry] = useState<string>(SUGGESTED_EXPIRY);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const created = await api<{ token: string }>('POST', '/api/api-tokens', {
        name,
        scope,
        ...(expiry && { expiresInDays: Number(expiry) }),
      });
      setName('');
      setError(undefined);
      onCreated(created.token);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setSaving(false);
  };

  return (
    <form className="max-w-md space-y-4" onSubmit={submit}>
      <Field
        label={t('name', { ns: 'common' })}
        hint={t('apiTokens.nameHint')}
        value={name}
        maxLength={100}
        onChange={(event) => setName(event.target.value)}
      />
      <div className="space-y-2">
        <Label htmlFor="api-token-scope">{t('apiTokens.whatItCanDo')}</Label>
        <NativeSelect
          id="api-token-scope"
          value={scope}
          onChange={(event) => setScope(event.target.value as 'read' | 'write')}
        >
          <NativeSelectOption value="read">{t('apiTokens.scopes.read')}</NativeSelectOption>
          <NativeSelectOption value="write">{t('apiTokens.scopes.write')}</NativeSelectOption>
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor="api-token-expiry">{t('apiTokens.expiresLabel')}</Label>
        <NativeSelect id="api-token-expiry" value={expiry} onChange={(event) => setExpiry(event.target.value)}>
          {EXPIRIES.map(({ days, label }) => (
            <NativeSelectOption key={days} value={days}>
              {t(`apiTokens.expiries.${label}`)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <p className="text-sm text-fg-muted">{t('apiTokens.expiresHint')}</p>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      {name.trim() && (
        <Button type="submit" disabled={saving}>
          {t('apiTokens.create')}
        </Button>
      )}
    </form>
  );
}

/** Where someone makes and revokes their own API tokens. Shown nowhere they cannot use them. */
export function ApiTokens() {
  const { t } = useTranslation('settings');
  // undefined while loading; null if there is no organisation to make tokens in.
  const [tokens, setTokens] = useState<ApiToken[] | null>();
  const [created, setCreated] = useState<string>();

  const load = () =>
    api<ApiToken[]>('GET', '/api/api-tokens').then(setTokens, () => setTokens(null));
  useEffect(() => {
    void load();
  }, []);

  if (!tokens) return null;

  return (
    <Section
      title={t('apiTokens.title')}
      description={t('apiTokens.description')}
    >
      <div className="space-y-6">
        {created && <NewToken token={created} onDone={() => setCreated(undefined)} />}
        {tokens.length > 0 && <TokenList tokens={tokens} onRevoked={load} />}
        <NewTokenForm
          onCreated={(token) => {
            setCreated(token);
            void load();
          }}
        />
      </div>
    </Section>
  );
}

/** Every token in the organisation, for owners and admins to keep an eye on and revoke. */
export function OrganisationApiTokens() {
  const { t } = useTranslation('settings');
  const [tokens, setTokens] = useState<ApiToken[]>();

  const load = () => api<ApiToken[]>('GET', '/api/api-tokens/organisation').then(setTokens, () => undefined);
  useEffect(() => {
    void load();
  }, []);

  if (!tokens) return null;

  return (
    <Section
      title={t('apiTokens.title')}
      description={t('apiTokens.organisationDescription')}
    >
      {tokens.length > 0 ? (
        <TokenList tokens={tokens} onRevoked={load} />
      ) : (
        <p className="text-sm text-muted-foreground">{t('apiTokens.none')}</p>
      )}
    </Section>
  );
}
