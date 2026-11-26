import type { GuestLinkInfo } from '@openscrum/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { MeetingBarSlot } from '@/components/MeetingBar';
import { Button } from '@/components/ui/button';
import { api } from '../api.ts';
import { AuthPage, Field, Form, Logo } from '../ui.tsx';
import { MeetingLoading } from './meeting/MeetingHeader.tsx';
import { PlanningSession } from './PlanningSession.tsx';

/**
 * The page a guest link opens. It asks for a name and nothing else, then takes
 * the guest into the session. Nobody needs an account.
 */
export function Guest() {
  const { t } = useTranslation('auth');
  const link = useParams().link!;
  const navigate = useNavigate();
  // undefined while loading, null if the link does not work, 'expired' if its time is over.
  const [info, setInfo] = useState<GuestLinkInfo | null | 'expired'>();

  useEffect(() => {
    api<GuestLinkInfo>('GET', `/api/guest/links/${encodeURIComponent(link)}`).then(
      setInfo,
      (error: { status?: number }) => setInfo(error.status === 410 ? 'expired' : null),
    );
  }, [link]);

  if (info === undefined) {
    return (
      <main className="grid min-h-svh place-items-center px-4">
        <MeetingLoading />
      </main>
    );
  }

  if (info === null || info === 'expired') {
    const expired = info === 'expired';
    return (
      <AuthPage
        title={expired ? t('guest.expiredTitle') : t('guest.invalidTitle')}
        description={expired ? t('guest.expiredDescription') : t('guest.invalidDescription')}
      >
        <Link className="text-brand-text underline underline-offset-4" to="/">
          {t('goToApp')}
        </Link>
      </AuthPage>
    );
  }

  // This browser joined already, so there is no need to ask again.
  if (info.joined) return <Navigate to={`/guest/${info.joined.sessionId}`} replace />;

  return (
    <AuthPage
      title={info.sessionName}
      description={t('guest.description', { organisation: info.organisationName })}
    >
      <Form
        submitLabel={t('guest.submit')}
        action={async ({ name = '' }) => {
          try {
            const { sessionId } = await api<{ sessionId: string }>(
              'POST',
              `/api/guest/links/${encodeURIComponent(link)}/join`,
              { name },
            );
            navigate(`/guest/${sessionId}`, { replace: true });
          } catch (error) {
            return (error as Error).message;
          }
        }}
      >
        <Field
          label={t('guest.yourName')}
          name="name"
          autoComplete="name"
          maxLength={40}
          required
          autoFocus
          hint={t('guest.hint')}
        />
      </Form>
    </AuthPage>
  );
}

/**
 * A guest's view of their session: the session itself, without the app
 * around it, under the same slim meeting bar members see, which says who the
 * guest is here and lets them leave. Leaving closes the session; the guest's
 * link lets them back in until their time in it runs out.
 */
export function GuestSession() {
  const { t } = useTranslation('auth');
  // Where the session's meeting bar is drawn.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // The name of the session the guest has left, once they have.
  const [left, setLeft] = useState<string>();

  if (left !== undefined) {
    return (
      <AuthPage title={t('guest.leftTitle', { name: left })} description={t('guest.leftDescription')}>
        <Button variant="outline" className="w-full" onClick={() => setLeft(undefined)}>
          {t('guest.rejoin')}
        </Button>
      </AuthPage>
    );
  }

  return (
    <div className="min-h-svh">
      <header
        data-meeting="planning"
        className="sticky top-0 z-10 border-b border-hairline bg-ground"
      >
        <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-meeting" />
        <div className="mx-auto flex h-12 max-w-6xl items-center gap-3 px-4">
          <Logo />
          <div ref={setSlot} className="flex min-w-0 flex-1 items-center self-stretch" />
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 pt-6 pb-20">
        <MeetingBarSlot value={slot}>
          <PlanningSession onLeave={setLeft} />
        </MeetingBarSlot>
      </main>
    </div>
  );
}
