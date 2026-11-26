import { cardsProblem, GUEST_LINK_EXPIRIES, type PlanningState } from '@openscrum/shared';
import { Layers, Link2 } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { api, errorMessage } from '../api.ts';
import { useFormat } from '../i18n/index.ts';
import { ConfirmButton, ErrorMessage } from '../ui.tsx';
import { CardsPicker } from './CardsPicker.tsx';
import { CopyField, MeetingHeader } from './meeting/MeetingHeader.tsx';

/**
 * Changes the session's cards. They can only be changed before anyone votes
 * on the current story, so that no vote is left on a card that has gone.
 */
function ChangeCards({
  state,
  open,
  onOpenChange,
}: {
  state: PlanningState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('planning');
  const [cards, setCards] = useState(state.cards);
  const [error, setError] = useState<string>();
  const voted = state.votes.length > 0;
  const unchanged = cards.join() === state.cards.join();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          className="space-y-5"
          onSubmit={async (event) => {
            event.preventDefault();
            const failure = await errorMessage(
              api('POST', `/api/planning/sessions/${state.id}/cards`, { cards }),
            );
            setError(failure);
            if (!failure) onOpenChange(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('title.changeCardsTitle')}</DialogTitle>
            <DialogDescription>
              {voted ? t('title.changeCardsVoted') : t('title.changeCardsDescription')}
            </DialogDescription>
          </DialogHeader>
          <CardsPicker cards={state.cards} onChange={setCards} disabled={voted} />
          <ErrorMessage>{error}</ErrorMessage>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('cancel', { ns: 'common' })}
            </Button>
            <Button type="submit" disabled={voted || unchanged || Boolean(cardsProblem(cards))}>
              {t('title.saveCards')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}


/**
 * The session's guest link, in Share: turns it on, replaces it or turns it
 * off. Replacing or turning it off removes the guests who joined by it, so
 * both ask first and say so. A link turned on or replaced can be given a
 * number of days to work for, and the panel says until when it works.
 */
function GuestLink({ state }: { state: PlanningState }) {
  const { t } = useTranslation('planning');
  const format = useFormat();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  // How many days the next link works for; empty for until it is turned off.
  const [days, setDays] = useState('');
  const base = `/api/planning/sessions/${state.id}/guest-link`;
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
      <Label htmlFor="guest-link-works-for">{t('title.guestLinkWorksFor')}</Label>
      <NativeSelect id="guest-link-works-for" value={days} onChange={(event) => setDays(event.target.value)}>
        <NativeSelectOption value="">{t('title.guestLinkForever')}</NativeSelectOption>
        {GUEST_LINK_EXPIRIES.map((count) => (
          <NativeSelectOption key={count} value={String(count)}>
            {t('title.guestLinkDays', { count })}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );

  return (
    <section aria-labelledby="guest-link-heading" className="space-y-3 border-t border-hairline pt-4">
      <div className="space-y-1">
        <h3 id="guest-link-heading" className="font-semibold">
          {t('title.guestLinkTitle')}
        </h3>
        <p className="text-fg-secondary">{t('title.guestLinkDescription')}</p>
      </div>
      {url ? (
        <>
          {/* Keyed by link, so a replaced link is copied afresh. */}
          <CopyField key={url} value={url} label={t('title.guestLinkTitle')} />
          <p className={expired ? 'text-destructive' : 'text-fg-secondary'}>
            {expiresAt
              ? t(expired ? 'title.guestLinkExpired' : 'title.guestLinkUntil', { when: format.dateTime(expiresAt) })
              : t('title.guestLinkNoEnd')}
          </p>
          <p className="text-fg-muted">{t('title.guestLinkWarning')}</p>
          <div className="flex flex-wrap items-end gap-2">
            {worksFor}
            <ConfirmButton
              tone="destructive"
              variant="outline"
              size="default"
              title={t('title.replaceLinkTitle')}
              description={t('title.replaceLinkConfirm')}
              confirmLabel={t('title.replaceLink')}
              onConfirm={() => change('POST')}
            >
              {t('title.replaceLink')}
            </ConfirmButton>
            <ConfirmButton
              tone="destructive"
              variant="outline"
              size="default"
              title={t('title.turnOffTitle')}
              description={t('title.turnOffConfirm')}
              confirmLabel={t('title.turnOff')}
              onConfirm={() => change('DELETE')}
            >
              {t('title.turnOff')}
            </ConfirmButton>
          </div>
        </>
      ) : (
        <>
          <p className="text-fg-muted">{t('title.guestLinkOff')}</p>
          <div className="flex flex-wrap items-end gap-2">
            {worksFor}
            <Button variant="outline" loading={pending} onClick={() => change('POST')}>
              <Link2 />
              {t('title.turnOn')}
            </Button>
          </div>
        </>
      )}
      <ErrorMessage>{error}</ErrorMessage>
    </section>
  );
}

/**
 * A planning poker session's meeting bar: what every meeting has (see
 * `MeetingHeader`), with the session's cards to change in its menu and its
 * guest link in Share.
 */
export function SessionHeader({
  state,
  ...header
}: { state: PlanningState } & Pick<
  ComponentProps<typeof MeetingHeader>,
  'status' | 'host' | 'summary' | 'actions' | 'share'
>) {
  const { t } = useTranslation('planning');
  const [changingCards, setChangingCards] = useState(false);

  return (
    <MeetingHeader
      {...header}
      type="planning"
      meeting={state}
      basePath={`/api/planning/sessions/${state.id}`}
      noun={t('title.noun')}
      deleteDescription={t('title.deleteDescription')}
      list={{ path: '/', label: t('session.allSessions') }}
      // A guest can only look: there is nothing in the menu for them.
      hideMenu={state.viewerIsGuest}
      share={
        header.share && {
          ...header.share,
          extra:
            state.canManageGuests && state.guestLinksAllowed ? <GuestLink state={state} /> : undefined,
        }
      }
      menuItems={
        !state.archived && (
          <DropdownMenuItem onSelect={() => setChangingCards(true)}>
            <Layers />
            {t('title.changeCards')}
          </DropdownMenuItem>
        )
      }
    >
      {/* Mounted only while open, so it starts from the session's cards each time. */}
      {changingCards && (
        <ChangeCards state={state} open={changingCards} onOpenChange={setChangingCards} />
      )}
    </MeetingHeader>
  );
}
