import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { authClient } from '../auth-client.ts';
import { useInstance } from '../instance.ts';
import { initials, useOrganisation } from '../organisation.ts';
import { ImportPeople } from './ImportPeople.tsx';
import { TeamsSection } from './teams/TeamsSection.tsx';
import {
  ConfirmButton,
  ErrorMessage,
  Field,
  Form,
  PageHeader,
  Section,
  Sections,
} from '../ui.tsx';

/**
 * A row of a list: who or what it is, then what can be done about it. The
 * actions sit beside the identity when there is room and drop underneath it
 * on a phone, so names and addresses are never cut short to make space.
 */
const rowClass = 'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3';
const identityClass = 'flex min-w-0 grow basis-64 items-center gap-3';
const actionsClass = 'flex items-center gap-1';

/** A button that copies an invitation link and briefly confirms that it did. */
function CopyLink({ id, email }: { id: string; email: string }) {
  const { t } = useTranslation('team');
  const [copied, setCopied] = useState(false);
  const link = `${location.origin}/invitations/${id}`;

  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={t('invite.copyLinkFor', { email })}
      title={link}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(link);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // Browsers only allow copying on HTTPS or localhost. On a plain
          // HTTP address, show the link so it can be copied by hand.
          prompt(t('invite.copyPrompt'), link);
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? t('invite.copied') : t('invite.copyLink')}
    </Button>
  );
}

/** Who is in the organisation, and the invitations waiting to be accepted. */
export function Team() {
  const { t } = useTranslation('team');
  const { user, organisation, role, canManage, refresh } = useOrganisation();
  const sendsEmail = useInstance()?.sendsEmail ?? false;
  const [error, setError] = useState<string>();
  const pendingInvitations = organisation.invitations.filter(
    (invitation) => invitation.status === 'pending',
  );

  /** Runs a member or invitation change, then reloads the lists. */
  const change = async (request: Promise<{ error: { message?: string } | null }>) => {
    const result = await request;
    setError(result.error ? (result.error.message ?? t('somethingWentWrong', { ns: 'common' })) : undefined);
    await refresh();
  };

  return (
    <>
      <PageHeader title={t('title')} description={t('description', { organisation: organisation.name })} />

      <Sections>
        <Section title={t('members.title')}>
          <div className="space-y-4">
            <ErrorMessage>{error}</ErrorMessage>
            <ul className="divide-y overflow-hidden rounded-lg border bg-card">
              {organisation.members.map((member) => {
                // Owners cannot be changed here, and nobody edits their own membership.
                const editable = canManage && member.role !== 'owner' && member.userId !== user.id;
                return (
                  <li key={member.id} className={rowClass}>
                    <div className={identityClass}>
                      <span
                        aria-hidden
                        className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-sm font-semibold"
                      >
                        {initials(member.user.name)}
                      </span>
                      <div className="min-w-0">
                        <p className="font-medium wrap-anywhere">{member.user.name}</p>
                        <p className="text-sm wrap-anywhere text-muted-foreground">
                          {member.user.email}
                        </p>
                      </div>
                    </div>
                    {/* Lines up under the name when it wraps below the avatar. */}
                    {editable ? (
                      <div className={`${actionsClass} pl-12 sm:pl-0`}>
                        <NativeSelect
                          size="sm"
                          // The class lands on a wrapper, so reach the select itself.
                          className="pointer-coarse:[&>select]:h-10"
                          aria-label={t('members.roleFor', { name: member.user.name })}
                          value={member.role}
                          onChange={(event) =>
                            change(
                              authClient.organization.updateMemberRole({
                                memberId: member.id,
                                role: event.target.value as 'admin' | 'member',
                              }),
                            )
                          }
                        >
                          <NativeSelectOption value="member">{t('roles.member')}</NativeSelectOption>
                          <NativeSelectOption value="admin">{t('roles.admin')}</NativeSelectOption>
                        </NativeSelect>
                        {role === 'owner' && (
                          <ConfirmButton
                            title={t('members.makeOwnerTitle', { name: member.user.name })}
                            description={t('members.makeOwnerDescription', {
                              name: member.user.name,
                              organisation: organisation.name,
                            })}
                            confirmLabel={t('members.makeOwner')}
                            onConfirm={async () => {
                              // Hand it on first, so there is always an owner.
                              const promoted = await authClient.organization.updateMemberRole({
                                memberId: member.id,
                                role: 'owner',
                              });
                              if (promoted.error) return change(Promise.resolve(promoted));
                              const ownMemberId = organisation.members.find(
                                (entry) => entry.userId === user.id,
                              )?.id;
                              await change(
                                authClient.organization.updateMemberRole({
                                  memberId: ownMemberId ?? '',
                                  role: 'admin',
                                }),
                              );
                            }}
                          >
                            {t('members.makeOwner')}
                          </ConfirmButton>
                        )}
                        <ConfirmButton
                          tone="destructive"
                          className="text-destructive"
                          title={t('members.removeTitle', { name: member.user.name })}
                          description={t('members.removeDescription', { organisation: organisation.name })}
                          confirmLabel={t('members.remove')}
                          onConfirm={() =>
                            change(
                              authClient.organization.removeMember({ memberIdOrEmail: member.id }),
                            )
                          }
                        >
                          {t('members.remove')}
                        </ConfirmButton>
                      </div>
                    ) : (
                      <div className="pl-12 sm:pl-0">
                        <Badge variant="secondary">{t(`roles.${member.role}`, { defaultValue: member.role })}</Badge>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </Section>

        <TeamsSection />

        {canManage && <ImportPeople onAdded={refresh} />}

        {canManage && (
          <Section
            title={t('invite.title')}
            description={
              sendsEmail ? t('invite.descriptionEmail') : t('invite.descriptionLink')
            }
          >
            <div className="space-y-8">
              <Form
                className="max-w-md space-y-4"
                submitLabel={sendsEmail ? t('invite.send') : t('invite.create')}
                action={async ({ email = '' }) => {
                  const { error: failure } = await authClient.organization.inviteMember({
                    email,
                    role: 'member',
                  });
                  // If only the email failed, the invitation exists and its
                  // link can be copied from the list.
                  await refresh();
                  if (failure) return failure.message ?? t('somethingWentWrong', { ns: 'common' });
                }}
              >
                <Field label={t('email', { ns: 'common' })} name="email" type="email" required />
              </Form>

              {pendingInvitations.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-sm font-medium">{t('invite.waiting')}</h3>
                  <ul className="divide-y rounded-lg border bg-card">
                    {pendingInvitations.map((invitation) => (
                      <li key={invitation.id} className={rowClass}>
                        <p className="min-w-0 grow basis-64 wrap-anywhere">{invitation.email}</p>
                        <div className={actionsClass}>
                          <CopyLink id={invitation.id} email={invitation.email} />
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive"
                            aria-label={t('invite.cancelFor', { email: invitation.email })}
                            onClick={() =>
                              change(
                                authClient.organization.cancelInvitation({
                                  invitationId: invitation.id,
                                }),
                              )
                            }
                          >
                            {t('cancel', { ns: 'common' })}
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </Section>
        )}
      </Sections>
    </>
  );
}
