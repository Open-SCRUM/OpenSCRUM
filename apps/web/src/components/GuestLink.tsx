import { GUEST_LINK_EXPIRIES, type MeetingGuestState } from '@openscrum/shared';
import { Link2, LogOut } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api, errorMessage } from '../api.ts';
import { useFormat } from '../i18n/index.ts';
import { CopyField } from '../pages/meeting/MeetingHeader.tsx';
import { ConfirmButton, ErrorMessage } from '../ui.tsx';

// What retrospectives, refinement meetings and health checks show about their
// guests: the guest link in Share, for whoever manages it, the Guest mark on
// those who joined by it, and, for a guest, who they are here and the way out.
// Planning poker has its own (SessionTitle.tsx, PlanningSession.tsx), which
// these follow.

/**
 * A meeting's guest link, in Share: turns it on, replaces it or turns it off.
 * Replacing or turning it off removes the guests who joined by it, so both ask
 * first and say so. A link turned on or replaced can be given a number of days
 * to work for, and the panel says until when it works. `description` says
 * what guests can do in this kind of meeting, and `kept` what becomes of what
 * they did once they are removed.
 */
export function GuestLink({
  basePath,
  state,
  description,
  kept,
}: {
  /** The meeting's API path, such as `/api/retrospectives/<id>`. */
  basePath: string;
  state: Pick<MeetingGuestState, 'guestLink' | 'guestLinkExpiresAt'>;
  description: string;
  kept: string;
}) {
  const { t } = useTranslation('meeting');
  const format = useFormat();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  // How many days the next link works for; empty for until it is turned off.
  const [days, setDays] = useState('');
  const base = `${basePath}/guest-link`;
  const url = state.guestLink ? `${location.origin}/join/${state.guestLink}` : undefined;
  const expiresAt = state.guestLinkExpiresAt ? new Date(state.guestLinkExpiresAt) : null;
  const expired = expiresAt !== null && expiresAt <= new Date();

  /** Sends a change to the server. The new state arrives over the WebSocket. */
  const change = async (method: 'POST' | 'DELETE') => {
    setPending(true);
    const body = method === 'POST' && days ? { expiresInDays: Number(days) } : undefined;
    setError(await errorMessage(api(method, base, body)));
    setPending(false);
  };

  /** How long the link that turning it on or replacing it makes works for. */
  const worksFor = (
    <div className="space-y-1.5">
      <Label htmlFor="guest-link-works-for">{t('guests.worksFor')}</Label>
      <NativeSelect id="guest-link-works-for" value={days} onChange={(event) => setDays(event.target.value)}>
        <NativeSelectOption value="">{t('guests.forever')}</NativeSelectOption>
        {GUEST_LINK_EXPIRIES.map((count) => (
          <NativeSelectOption key={count} value={String(count)}>
            {t('guests.days', { count })}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );

  return (
    <section aria-labelledby="guest-link-heading" className="space-y-3 border-t border-hairline pt-4">
      <div className="space-y-1">
        <h3 id="guest-link-heading" className="font-semibold">
          {t('guests.title')}
        </h3>
        <p className="text-fg-secondary">{description}</p>
      </div>
      {url ? (
        <>
          {/* Keyed by link, so a replaced link is copied afresh. */}
          <CopyField key={url} value={url} label={t('guests.title')} />
          <p className={expired ? 'text-destructive' : 'text-fg-secondary'}>
            {expiresAt
              ? t(expired ? 'guests.expired' : 'guests.until', { when: format.dateTime(expiresAt) })
              : t('guests.noEnd')}
          </p>
          <p className="text-fg-muted">{`${t('guests.warning')} ${kept}`}</p>
          <div className="flex flex-wrap items-end gap-2">
            {worksFor}
            <ConfirmButton
              tone="destructive"
              variant="outline"
              size="default"
              title={t('guests.replaceTitle')}
              description={`${t('guests.replaceConfirm')} ${kept}`}
              confirmLabel={t('guests.replace')}
              onConfirm={() => change('POST')}
            >
              {t('guests.replace')}
            </ConfirmButton>
            <ConfirmButton
              tone="destructive"
              variant="outline"
              size="default"
              title={t('guests.turnOffTitle')}
              description={`${t('guests.turnOffConfirm')} ${kept}`}
              confirmLabel={t('guests.turnOff')}
              onConfirm={() => change('DELETE')}
            >
              {t('guests.turnOff')}
            </ConfirmButton>
          </div>
        </>
      ) : (
        <>
          <p className="text-fg-muted">{t('guests.off')}</p>
          <div className="flex flex-wrap items-end gap-2">
            {worksFor}
            <Button variant="outline" loading={pending} onClick={() => change('POST')}>
              <Link2 />
              {t('guests.turnOn')}
            </Button>
          </div>
        </>
      )}
      <ErrorMessage>{error}</ErrorMessage>
    </section>
  );
}

/** Marks someone who joined by the guest link, wherever people are listed. */
export function GuestMark() {
  const { t } = useTranslation('meeting');
  return (
    <Badge variant="secondary" className="shrink-0">
      {t('guests.guest')}
    </Badge>
  );
}

/**
 * For a guest, in the meeting bar: who they are here, and the way out.
 * Leaving closes the meeting, which takes them off the list of who is here;
 * their link still lets them back in until it runs out.
 */
export function GuestLeave({ name, onLeave }: { name: string | undefined; onLeave: () => void }) {
  const { t } = useTranslation('meeting');
  return (
    <>
      {name && (
        <span className="mr-2 truncate text-sm text-fg-muted max-sm:hidden">
          <Trans t={t} i18nKey="guests.joiningAs" values={{ name }} components={{ name: <span className="text-fg" /> }} />
        </span>
      )}
      <Button variant="ghost" onClick={onLeave}>
        <LogOut />
        <span className="max-sm:sr-only">{t('guests.leave')}</span>
      </Button>
    </>
  );
}
