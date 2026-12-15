import {
  SESSION_DELETED_CLOSE_CODE,
  type ConfidenceVoteState,
  type ConfidenceVoteSummary,
} from '@openscrum/shared';
import { ArrowLeft, ListChecks } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useLiveSocket } from '@/lib/live-socket';
import { api, errorMessage } from '../../api.ts';
import { GuestLeave, GuestLink } from '../../components/GuestLink.tsx';
import { SummaryExport } from '../../components/SummaryExport.tsx';
import { ErrorMessage, PageTitle } from '../../ui.tsx';
import { BackToMeeting, MeetingHeader, MeetingLoading } from '../meeting/MeetingHeader.tsx';
import { ConfidenceVotePanel } from './ConfidenceVotePanel.tsx';

/**
 * Full-page view of a sprint confidence vote (standalone, or opened directly
 * from a planning session / capacity plan / action item link / guest link).
 */
export function ConfidenceVotePage({
  onLeave,
}: {
  /** For a guest: leaves the check. */
  onLeave?: (name: string) => void;
} = {}) {
  const { t } = useTranslation('confidence');
  const id = useParams().id!;
  const navigate = useNavigate();
  const inGuestPage = useLocation().pathname.startsWith('/guest/');
  const [showSummary, setShowSummary] = useState(false);
  const [summary, setSummary] = useState<ConfidenceVoteSummary>();
  const [error, setError] = useState<string>();

  const { state } = useLiveSocket<ConfidenceVoteState>(
    `/ws/confidence-votes/${id}`,
    `/api/confidence-votes/${id}`,
    (event) => {
      if (event.code !== SESSION_DELETED_CLOSE_CODE) return false;
      navigate('/confidence-votes', { replace: true, state: { notice: t('list.deleted') } });
      return true;
    },
  );

  const summaryVersion = state
    ? JSON.stringify([state.round, state.revealed, state.votes.length, state.risks.length, state.actionItems.length])
    : '';

  useEffect(() => {
    if (!showSummary || !state || state.viewerIsGuest) return;
    api<ConfidenceVoteSummary>('GET', `/api/confidence-votes/${id}/summary`).then(
      setSummary,
      (failure: Error) => setError(failure.message),
    );
  }, [showSummary, id, summaryVersion, state]);

  if (state === undefined) return <MeetingLoading />;

  if (state === null) {
    return (
      <div className="mx-auto max-w-md space-y-4 py-16 text-center">
        <PageTitle title={t('panel.notFound')} />
        <h1 className="text-2xl font-semibold tracking-tight">{t('panel.notFound')}</h1>
        <p className="text-fg-secondary">
          {inGuestPage ? t('panel.guestLinkGone') : t('panel.notFoundDescription')}
        </p>
        {!inGuestPage && (
          <Button asChild variant="outline">
            <Link to="/confidence-votes">{t('panel.allChecks')}</Link>
          </Button>
        )}
      </div>
    );
  }

  const base = `/api/confidence-votes/${id}`;
  const guest = state.viewerIsGuest;
  const myName = [...state.participants, ...state.votes].find((p) => p.userId === state.viewerId)?.name;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <MeetingHeader
        type="planning"
        meeting={{
          name: state.name,
          archived: state.archived,
          canDelete: state.canDelete,
        }}
        basePath={base}
        noun={t('panel.noun')}
        deleteDescription={t('panel.deleteDescription')}
        list={{ path: '/confidence-votes', label: t('panel.allChecks') }}
        hideMenu={guest || state.planningSessionId !== null || state.capacityPlanId !== null}
        host={
          !state.archived && !state.inheritsHostSettings && !guest
            ? {
                meeting: {
                  facilitated: state.facilitated,
                  facilitatorId: state.facilitatorId,
                  facilitatorVotes: state.facilitatorVotes,
                  canTakeOver: state.canTakeOver,
                  participants: state.participants.filter((p) => !p.guest),
                },
                userId: state.viewerId,
              }
            : undefined
        }
        summary={
          !guest
            ? {
                shown: showSummary,
                onToggle: () => setShowSummary(!showSummary),
                label: showSummary ? t('summary.backToVote') : t('summary.title'),
                icon: ListChecks,
              }
            : undefined
        }
        share={
          guest
            ? undefined
            : {
                path: `/confidence-votes/${id}`,
                extra:
                  state.canManageGuests && state.guestLinksAllowed ? (
                    <GuestLink
                      basePath={base}
                      state={{
                        guestLink: state.guestLink,
                        guestLinkExpiresAt: state.guestLinkExpiresAt,
                      }}
                      description={t('panel.guestDescription')}
                      kept={t('panel.guestKept')}
                    />
                  ) : undefined,
              }
        }
        actions={onLeave && <GuestLeave name={myName} onLeave={() => onLeave(state.name)} />}
      />

      {!guest && state.planningSessionId && (
        <div>
          <Link
            to={`/planning/${state.planningSessionId}`}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground underline-offset-2 hover:underline"
          >
            <ArrowLeft aria-hidden className="size-4" />
            {t('panel.backToPlanning')}
          </Link>
        </div>
      )}
      {!guest && state.capacityPlanId && (
        <div>
          <Link
            to={`/capacity/${state.capacityPlanId}`}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground underline-offset-2 hover:underline"
          >
            <ArrowLeft aria-hidden className="size-4" />
            {t('panel.backToCapacity')}
          </Link>
        </div>
      )}

      {state.archived && !guest && !state.planningSessionId && !state.capacityPlanId && (
        <Alert role="status">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {t('panel.archived')}
            <Button
              size="sm"
              variant="outline"
              onClick={async () => setError(await errorMessage(api('POST', `${base}/restore`)))}
            >
              {t('panel.restore')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <ErrorMessage>{error}</ErrorMessage>

      {showSummary && !guest ? (
        <div className="space-y-4">
          <BackToMeeting label={t('summary.backToVote')} onClick={() => setShowSummary(false)} />
          {summary && (
            <section className="space-y-4 rounded-xl border border-hairline bg-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold">{t('summary.title')}</h2>
                <SummaryExport base={base} text={summary.text} markdown={`${base}/summary.md`} />
              </div>
              <pre className="whitespace-pre-wrap rounded-lg border border-hairline bg-panel p-4 font-sans text-sm leading-relaxed">
                {summary.text}
              </pre>
            </section>
          )}
        </div>
      ) : (
        <ConfidenceVotePanel voteId={id} />
      )}
    </div>
  );
}
