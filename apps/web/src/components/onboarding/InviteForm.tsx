import { CircleCheck, Plus, X } from 'lucide-react';
import { useId, useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { authClient } from '../../auth-client.ts';
import { ErrorMessage } from '../../ui.tsx';

type Role = 'member' | 'admin';
type Row = { key: number; email: string; role: Role; error?: string };

/** The addresses in pasted text, such as a list copied from a spreadsheet or an email's To line. */
const addressesIn = (text: string) => text.match(/[^\s,;<>()"']+@[^\s,;<>()"']+/g) ?? [];

/**
 * Invites several people at once, each with a role: one row an address, and
 * a list pasted into any row becomes a row for each address in it. Rows that
 * could not be invited stay, with why; the rest are cleared. `actions` sit
 * beside the button, such as a way to skip this.
 */
export function InviteForm({
  sendsEmail,
  onInvited,
  actions,
}: {
  sendsEmail: boolean;
  /** Called after any invitation was made, to reload the list of them. */
  onInvited: () => unknown;
  actions?: ReactNode;
}) {
  const { t } = useTranslation('onboarding');
  const id = useId();
  const nextKey = useRef(1);
  const fresh = (email = '', role: Role = 'member'): Row => ({ key: nextKey.current++, email, role });
  const [rows, setRows] = useState<Row[]>(() => [fresh()]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  const filled = rows.filter((row) => row.email.trim() !== '');

  /**
   * Why an invitation was not sent. The server's limits on invitations
   * (apps/server/src/auth.ts) are said in the language being shown, with the
   * hours until more can be sent; anything else in the server's own words.
   */
  const reasonFor = (failure: { code?: string; message?: string; retryAfter?: unknown }) => {
    const hours = Math.max(1, Math.ceil(Number(failure.retryAfter) / 3600)) || 1;
    if (failure.code === 'INVITATIONS_PER_DAY') return t('invite.dailyLimit', { count: hours });
    if (failure.code === 'ORGANISATION_INVITATIONS_PER_DAY') {
      return t('invite.organisationDailyLimit', { count: hours });
    }
    if (failure.code === 'TOO_MANY_REQUESTS') return t('invite.tooFast');
    return failure.message ?? t('somethingWentWrong', { ns: 'common' });
  };
  const change = (key: number, update: Partial<Row>) =>
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...update, error: undefined } : row)),
    );

  /** A pasted list fills this row with its first address and adds a row for each of the others. */
  const paste = (row: Row, event: ClipboardEvent<HTMLInputElement>) => {
    const found = addressesIn(event.clipboardData.getData('text'));
    if (found.length < 2) return;
    event.preventDefault();
    const known = new Set(
      rows.filter((other) => other.key !== row.key).map((other) => other.email.toLowerCase()),
    );
    const unseen = [...new Set(found.map((email) => email.toLowerCase()))].filter(
      (email) => !known.has(email),
    );
    const [first = '', ...others] = unseen;
    setRows((current) =>
      current.flatMap((other) =>
        other.key === row.key
          ? [{ ...other, email: first, error: undefined }, ...others.map((email) => fresh(email, row.role))]
          : [other],
      ),
    );
  };

  const submit = async () => {
    setError(undefined);
    setDone(undefined);
    if (filled.length === 0) return setError(t('invite.none'));
    setPending(true);
    const left: Row[] = [];
    const invited: string[] = [];
    // One at a time, so that each row learns its own answer.
    for (const [index, row] of filled.entries()) {
      const email = row.email.trim();
      const { error: failure } = await authClient.organization.inviteMember({ email, role: row.role });
      if (!failure) {
        invited.push(email);
        continue;
      }
      const error = reasonFor(failure);
      // Over a limit, the rest would be refused too, so they are kept unsent with the same reason.
      if (failure.status === 429) {
        left.push(...filled.slice(index).map((rest) => ({ ...rest, error })));
        break;
      }
      left.push({ ...row, error });
    }
    setPending(false);
    setRows(left.length > 0 ? left : [fresh()]);
    // Even a failed one may exist, when only its email could not be sent.
    await onInvited();
    if (invited.length > 0) {
      const key = sendsEmail ? 'invite.sent' : 'invite.created';
      setDone(t(key, { count: invited.length, email: invited[0] }));
    }
  };

  const count = Math.max(1, filled.length);

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="space-y-2">
        <Label htmlFor={`${id}-0`}>{t('invite.emails')}</Label>
        <ul className="space-y-2">
          {rows.map((row, index) => {
            const number = index + 1;
            return (
              <li key={row.key} className="space-y-1">
                <div className="flex gap-2">
                  <Input
                    id={`${id}-${index}`}
                    type="email"
                    autoComplete="off"
                    className="min-w-0 flex-1"
                    aria-label={rows.length > 1 ? t('invite.emailNumber', { number }) : undefined}
                    aria-invalid={row.error ? true : undefined}
                    aria-describedby={row.error ? `${id}-${row.key}-error` : `${id}-hint`}
                    value={row.email}
                    onChange={(event) => change(row.key, { email: event.target.value })}
                    onPaste={(event) => paste(row, event)}
                  />
                  <NativeSelect
                    className="shrink-0"
                    aria-label={t('invite.roleNumber', { number })}
                    value={row.role}
                    onChange={(event) => change(row.key, { role: event.target.value as Role })}
                  >
                    <NativeSelectOption value="member">
                      {t('roles.member', { ns: 'team' })}
                    </NativeSelectOption>
                    <NativeSelectOption value="admin">
                      {t('roles.admin', { ns: 'team' })}
                    </NativeSelectOption>
                  </NativeSelect>
                  {rows.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t('invite.removeNumber', { number })}
                      onClick={() =>
                        setRows((current) => current.filter((other) => other.key !== row.key))
                      }
                    >
                      <X />
                    </Button>
                  )}
                </div>
                {row.error && (
                  <p id={`${id}-${row.key}-error`} className="text-sm text-danger-text">
                    {row.error}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        <p id={`${id}-hint`} className="text-sm text-fg-muted">
          {t('invite.hint')}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2.5"
          onClick={() => setRows((current) => [...current, fresh('', current.at(-1)?.role)])}
        >
          <Plus />
          {t('invite.add')}
        </Button>
      </div>

      <ErrorMessage>{error}</ErrorMessage>
      {/* Always in the page, so that a screen reader hears what lands in it. */}
      <div role="status" className="empty:hidden">
        {done && (
          <p className="flex items-center gap-2 text-sm text-fg-secondary">
            <CircleCheck aria-hidden className="size-4 shrink-0 text-success-text" />
            {done}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" loading={pending}>
          {sendsEmail ? t('invite.send', { count }) : t('invite.create', { count })}
        </Button>
        {actions}
      </div>
    </form>
  );
}
