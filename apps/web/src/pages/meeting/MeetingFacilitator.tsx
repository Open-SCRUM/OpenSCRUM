import { useContext, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api, errorMessage } from '../../api.ts';
import { OrganisationContext } from '../../organisation.ts';
import { ErrorMessage } from '../../ui.tsx';

/** What a meeting says about who runs it, as every kind of meeting's state has it. */
export type HostedMeeting = {
  /** Whether only the host moves the meeting on. */
  facilitated: boolean;
  /** The host while it is hosted, and who would be on switching it on; null if they left. */
  facilitatorId: string | null;
  /** Whether the viewer is an owner or admin who is not the host. */
  canTakeOver: boolean;
  /** The people who have the meeting open, any of whom can be handed the role. */
  participants: { userId: string; name: string }[];
  /**
   * Whether the host takes part too. Leave it out for a meeting where that
   * is not a choice, and the "I vote too" switch is not shown.
   */
  facilitatorVotes?: boolean;
};

/**
 * Who hosts a meeting, as the person looking can see it: the host's name,
 * whether they may change who hosts, and whether there is anything to show
 * them at all. Someone who can change nothing sees the host only while
 * there is one, which is what explains the controls they do not have.
 */
export function useHost(meeting: HostedMeeting, userId: string) {
  const { t } = useTranslation('meeting');
  // Outside the app (a guest's page) only the people here are known.
  const members = useContext(OrganisationContext)?.organisation.members;
  const id = meeting.facilitatorId;
  const name =
    id === null
      ? t('host.nobody')
      : (meeting.participants.find((person) => person.userId === id)?.name ??
        members?.find((member) => member.userId === id)?.user.name ??
        t('host.someone'));
  const isHost = id === userId;
  const canChange = isHost || meeting.canTakeOver;
  return {
    name,
    isHost,
    canChange,
    shown: canChange || meeting.facilitated,
    /** The control's name: "Host: Priya", or "No host" while anyone can move it on. */
    label: meeting.facilitated ? t('host.label', { name }) : t('host.none'),
  };
}

/**
 * Who runs a live meeting, and what that means. With a host, only they move
 * the meeting on; without one, anyone who has it open can. The host, and
 * owners and admins, can switch hosting on and off; the host can hand the
 * role to someone else, and an owner or admin can take it over. Anyone else
 * is only told who hosts.
 *
 * Any kind of meeting can use it, as long as it has the same routes under
 * `basePath`: POST `facilitated` and `facilitator`, and, for a meeting where
 * the host can sit out, `facilitator-votes`. The new state arrives over the
 * meeting's WebSocket.
 */
export function MeetingFacilitator({
  meeting,
  basePath,
  userId,
  open,
  onOpenChange,
}: {
  meeting: HostedMeeting;
  /** The meeting's API path, such as `/api/refinements/<id>`. */
  basePath: string;
  /** The person looking at the page. */
  userId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('meeting');
  const id = useId();
  const [error, setError] = useState<string>();
  const host = useHost(meeting, userId);

  /** Sends a change to the server. The new state arrives over the WebSocket. */
  const change = async (path: string, body: object) =>
    setError(await errorMessage(api('POST', `${basePath}/${path}`, body)));

  // Anyone else who has the meeting open can be handed the role.
  const others = meeting.participants.filter((person) => person.userId !== meeting.facilitatorId);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        setError(undefined);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('host.title')}</DialogTitle>
          <DialogDescription>{t('host.explain')}</DialogDescription>
        </DialogHeader>
        <p className="font-medium" aria-live="polite">
          {meeting.facilitated
            ? host.isHost
              ? t('host.you')
              : t('host.hosting', { name: host.name })
            : t('host.anyone')}
        </p>
        {host.canChange && (
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <Checkbox
                id={`${id}-hosted`}
                className="mt-0.5"
                checked={meeting.facilitated}
                onCheckedChange={(checked) => change('facilitated', { facilitated: checked === true })}
              />
              <div className="space-y-0.5">
                <Label htmlFor={`${id}-hosted`}>{t('host.switch')}</Label>
                {!meeting.facilitated && (
                  <p className="text-fg-muted">{t('host.switchHint', { name: host.name })}</p>
                )}
              </div>
            </div>

            {meeting.facilitated && host.isHost && meeting.facilitatorVotes !== undefined && (
              <div className="flex items-center gap-3">
                <Checkbox
                  id={`${id}-votes`}
                  checked={meeting.facilitatorVotes}
                  onCheckedChange={(checked) =>
                    change('facilitator-votes', { votes: checked === true })
                  }
                />
                <Label htmlFor={`${id}-votes`}>{t('facilitator.votesToo')}</Label>
              </div>
            )}

            {meeting.facilitated && others.length > 0 && (
              <div className="space-y-2">
                <Label htmlFor={`${id}-hand-over`}>{t('host.handOverLabel')}</Label>
                <NativeSelect
                  id={`${id}-hand-over`}
                  className="w-full"
                  value=""
                  onChange={(event) =>
                    event.target.value && change('facilitator', { userId: event.target.value })
                  }
                >
                  <NativeSelectOption value="">{t('facilitator.handOver')}</NativeSelectOption>
                  {others.map((person) => (
                    <NativeSelectOption key={person.userId} value={person.userId}>
                      {person.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}
          </div>
        )}
        <ErrorMessage>{error}</ErrorMessage>
        <DialogFooter>
          {meeting.facilitated && meeting.canTakeOver && (
            <Button variant="outline" onClick={() => change('facilitator', { userId })}>
              {t('host.takeOver')}
            </Button>
          )}
          <Button onClick={() => onOpenChange(false)}>{t('host.done')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
