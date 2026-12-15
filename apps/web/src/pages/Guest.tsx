import type { GuestLinkInfo, GuestMeetingKind } from '@openscrum/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { MeetingBarSlot } from '@/components/MeetingBar';
import { SkipLink } from '@/components/SkipLink';
import { Button } from '@/components/ui/button';
import { api } from '../api.ts';
import { AuthPage, Field, Form, Logo } from '../ui.tsx';
import { ConfidenceVotePage } from './confidence/ConfidenceVotePage.tsx';
import { HealthCheck } from './health-checks/HealthCheck.tsx';
import { MeetingLoading } from './meeting/MeetingHeader.tsx';
import { PlanningSession } from './PlanningSession.tsx';
import { Refinement } from './refinement/Refinement.tsx';
import { Retrospective } from './retrospectives/Retrospective.tsx';
import { SprintReview } from './sprint-reviews/SprintReview.tsx';

/** Where a guest opens the meeting they joined, outside the app: `/guest/…`. */
const guestPath = (kind: GuestMeetingKind, id: string) =>
  ({
    planning: `/guest/${id}`,
    retrospective: `/guest/retrospectives/${id}`,
    refinement: `/guest/refinement/${id}`,
    'health-check': `/guest/health-checks/${id}`,
    'sprint-review': `/guest/sprint-reviews/${id}`,
    'confidence-vote': `/guest/confidence-votes/${id}`,
  })[kind];

/** What the page says about each kind of meeting besides planning poker, which has the original words. */
const joining = {
  retrospective: { description: 'guest.descriptionRetrospective', hint: 'guest.hintRetrospective' },
  refinement: { description: 'guest.descriptionRefinement', hint: 'guest.hintRefinement' },
  'health-check': { description: 'guest.descriptionHealthCheck', hint: 'guest.hintHealthCheck' },
  'sprint-review': { description: 'guest.descriptionSprintReview', hint: 'guest.hintSprintReview' },
  'confidence-vote': { description: 'guest.descriptionConfidenceVote', hint: 'guest.hintConfidenceVote' },
} as const;

/**
 * The page a guest link opens. It asks for a name and nothing else, then takes
 * the guest into the meeting: a planning poker session, a retrospective, a
 * refinement meeting or a health check. Nobody needs an account.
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
  if (info.joined) return <Navigate to={guestPath(info.kind, info.joined.sessionId)} replace />;
  const words = info.kind === 'planning' ? undefined : joining[info.kind];

  return (
    <AuthPage
      title={info.sessionName}
      description={t(words?.description ?? 'guest.description', { organisation: info.organisationName })}
    >
      <Form
        submitLabel={words ? t('guest.submitMeeting') : t('guest.submit')}
        action={async ({ name = '' }) => {
          try {
            const { sessionId } = await api<{ sessionId: string }>(
              'POST',
              `/api/guest/links/${encodeURIComponent(link)}/join`,
              { name },
            );
            navigate(guestPath(info.kind, sessionId), { replace: true });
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
          hint={t(words?.hint ?? 'guest.hint')}
        />
      </Form>
    </AuthPage>
  );
}

/**
 * A guest's view of the meeting they joined: the meeting itself, without the
 * app around it, under the same slim meeting bar members see, which says who
 * the guest is here and lets them leave. Leaving closes the meeting; the
 * guest's link lets them back in until their time in it runs out.
 */
export function GuestSession({ kind = 'planning' }: { kind?: GuestMeetingKind } = {}) {
  const { t } = useTranslation('auth');
  // Where the meeting's bar is drawn.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // The name of the meeting the guest has left, once they have.
  const [left, setLeft] = useState<string>();

  if (left !== undefined) {
    return (
      <AuthPage
        title={t('guest.leftTitle', { name: left })}
        description={kind === 'planning' ? t('guest.leftDescription') : t('guest.leftDescriptionMeeting')}
      >
        <Button variant="outline" className="w-full" onClick={() => setLeft(undefined)}>
          {t('guest.rejoin')}
        </Button>
      </AuthPage>
    );
  }

  const meeting = {
    planning: <PlanningSession onLeave={setLeft} />,
    retrospective: <Retrospective onLeave={setLeft} />,
    refinement: <Refinement onLeave={setLeft} />,
    'health-check': <HealthCheck onLeave={setLeft} />,
    'sprint-review': <SprintReview onLeave={setLeft} />,
    'confidence-vote': <ConfidenceVotePage onLeave={setLeft} />,
  }[kind];

  return (
    <div className="min-h-svh">
      <SkipLink />
      <header
        data-meeting={kind}
        className="sticky top-0 z-10 border-b border-hairline bg-ground"
      >
        <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-meeting" />
        <div className="mx-auto flex h-12 max-w-6xl items-center gap-3 px-4">
          <Logo />
          <div ref={setSlot} className="flex min-w-0 flex-1 items-center self-stretch" />
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto max-w-6xl px-4 pt-6 pb-20 outline-none">
        <MeetingBarSlot value={slot}>{meeting}</MeetingBarSlot>
      </main>
    </div>
  );
}
