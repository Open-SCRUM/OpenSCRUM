import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { authClient } from '../../auth-client.ts';
import { useInstance } from '../../instance.ts';
import { Logo, PageTitle } from '../../ui.tsx';
import { CopyLink } from './CopyLink.tsx';
import { InviteForm } from './InviteForm.tsx';

/**
 * The step after naming a new organisation: invite the people to meet with,
 * or skip it, then on to the home page. Shown on its own, as the sign-up pages
 * are, with room for an address and a role on each row.
 */
export function InviteStep() {
  const { t } = useTranslation('onboarding');
  const navigate = useNavigate();
  const instance = useInstance();
  const { data: session } = authClient.useSession();
  const { data: organisation, refetch } = authClient.useActiveOrganization();
  if (!instance || !session || !organisation) return null;

  // Only an owner or admin can invite; anyone else has nothing to do here.
  const role = organisation.members.find((member) => member.userId === session.user.id)?.role;
  if (role !== 'owner' && role !== 'admin') return <Navigate to="/" replace />;

  const invited = organisation.invitations.filter((invitation) => invitation.status === 'pending');
  const goHome = () => navigate('/', { replace: true });

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-8 px-4 py-12">
      <div className="flex items-center gap-2 text-base font-semibold">
        <Logo />
        {/* i18n-ignore: the product's name */}
        OpenSCRUM
      </div>
      <Card className="w-full max-w-lg [--card-spacing:--spacing(6)]">
        <CardHeader>
          <CardTitle className="text-xl">
            <PageTitle title={t('step.title')} />
            <h1>{t('step.title')}</h1>
          </CardTitle>
          <CardDescription className="text-fg-secondary">
            {instance.sendsEmail
              ? t('step.descriptionEmail', { organisation: organisation.name })
              : t('step.descriptionLink')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <InviteForm
            sendsEmail={instance.sendsEmail}
            onInvited={() => refetch()}
            actions={
              <Button type="button" variant={invited.length > 0 ? 'outline' : 'ghost'} onClick={goHome}>
                {invited.length > 0 ? t('continue', { ns: 'common' }) : t('step.skip')}
              </Button>
            }
          />

          {invited.length > 0 && (
            <div className="space-y-3">
              <h2 className="text-sm font-medium">{t('step.invited')}</h2>
              <ul className="divide-y rounded-lg border bg-card">
                {invited.map((invitation) => (
                  <li
                    key={invitation.id}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3"
                  >
                    <span className="min-w-0 grow basis-48 text-sm wrap-anywhere">
                      {invitation.email}
                      <span className="text-fg-muted">
                        {' · '}
                        {t(`roles.${invitation.role}`, { ns: 'team', defaultValue: invitation.role })}
                      </span>
                    </span>
                    <CopyLink id={invitation.id} email={invitation.email} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
