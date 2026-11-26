import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { api } from '../../api.ts';
import { ErrorMessage, InlineForm } from '../../ui.tsx';
import { CopyValue } from './sections.tsx';

type Account = { id: string; name: string; email: string };

/**
 * Lets an instance administrator make a one-time link for someone to choose a
 * new password, to pass on by hand: the way back in when the instance does not
 * send email. The link is shown once, here, and never again.
 */
export function PasswordResetLinks() {
  const { t } = useTranslation('instance');
  const [accounts, setAccounts] = useState<Account[]>();
  const [link, setLink] = useState<{ email: string; url: string }>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();

  return (
    <div className="space-y-4">
      <InlineForm
        label={t('resetLinks.searchLabel')}
        placeholder={t('resetLinks.searchPlaceholder')}
        submitLabel={t('resetLinks.search')}
        action={async (search) => {
          try {
            const query = new URLSearchParams({ search });
            setAccounts((await api<{ accounts: Account[] }>('GET', `/api/instance/accounts?${query}`)).accounts);
            setLink(undefined);
            setError(undefined);
          } catch (failure) {
            return (failure as Error).message;
          }
        }}
      />
      {accounts && accounts.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('resetLinks.noMatch')}</p>
      )}
      {accounts && accounts.length > 0 && (
        <ul className="divide-y divide-hairline rounded-md border">
          {accounts.map((account) => (
            <li key={account.id} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{account.name}</p>
                <p className="truncate text-sm text-muted-foreground">{account.email}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                loading={pending === account.id}
                onClick={async () => {
                  setPending(account.id);
                  try {
                    setLink(
                      await api<{ email: string; url: string }>('POST', '/api/instance/password-reset-links', {
                        userId: account.id,
                      }),
                    );
                    setError(undefined);
                  } catch (failure) {
                    setLink(undefined);
                    setError((failure as Error).message);
                  }
                  setPending(undefined);
                }}
              >
                {t('resetLinks.create')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorMessage>{error}</ErrorMessage>
      {link && (
        <div className="space-y-2">
          <CopyValue label={t('resetLinks.linkFor', { email: link.email })} value={link.url} />
          <p className="text-sm text-muted-foreground">{t('resetLinks.linkHint')}</p>
        </div>
      )}
    </div>
  );
}
