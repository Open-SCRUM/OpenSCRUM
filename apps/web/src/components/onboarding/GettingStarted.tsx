import { ONBOARDING_STEPS, type OnboardingInfo, type OnboardingStep } from '@openscrum/shared';
import { Check } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { api } from '../../api.ts';
import { ErrorMessage } from '../../ui.tsx';

/** Whether the checklist has anything left to show. */
export const showsChecklist = (info: OnboardingInfo | undefined): info is OnboardingInfo =>
  Boolean(info && !info.dismissed && ONBOARDING_STEPS.some((step) => !info.done[step]));

/**
 * The getting-started checklist on the home page, for an owner or admin of a
 * new organisation: what is left between them and their team's first meeting.
 * Each step is ticked off by the server from what the organisation has (see
 * onboarding.ts on the server). It goes once every step is done, or once
 * someone dismisses it, for the whole organisation.
 */
export function GettingStarted({ info, onDismissed }: { info: OnboardingInfo; onDismissed: () => void }) {
  const { t } = useTranslation('onboarding');
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string>();

  const startSample = async () => {
    setError(undefined);
    setStarting(true);
    try {
      const { id } = await api<{ id: string }>('POST', '/api/onboarding/sample-session');
      navigate(`/planning/${id}`);
    } catch (failure) {
      setError((failure as Error).message);
      setStarting(false);
    }
  };

  const dismiss = async () => {
    setError(undefined);
    try {
      await api('POST', '/api/onboarding/dismiss');
      onDismissed();
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  const link = (to: string, label: string) => (
    <Button asChild variant="outline" size="sm">
      <Link to={to}>{label}</Link>
    </Button>
  );
  const actions: Record<OnboardingStep, ReactNode> = {
    invite: link('/team', t('checklist.invite.action')),
    tracker: link('/settings#trackers', t('checklist.tracker.action')),
    team: link('/team', t('checklist.team.action')),
    meeting: (
      <>
        <Button variant="outline" size="sm" loading={starting} onClick={startSample}>
          {t('checklist.meeting.action')}
        </Button>
        <Button asChild variant="ghost" size="sm">
          <Link to="/planning">{t('checklist.meeting.own')}</Link>
        </Button>
      </>
    ),
  };
  const done = ONBOARDING_STEPS.filter((step) => info.done[step]).length;

  return (
    <section aria-labelledby="get-started-heading" className="rounded-lg border bg-card">
      <div className="flex items-start justify-between gap-4 border-b px-4 py-3">
        <div className="space-y-0.5">
          <h2 id="get-started-heading" className="font-semibold">
            {t('checklist.title')}
          </h2>
          <p className="text-sm text-fg-muted">
            {t('checklist.progress', { done, total: ONBOARDING_STEPS.length })}
          </p>
        </div>
        <Button variant="ghost" size="sm" aria-label={t('checklist.dismissLabel')} onClick={dismiss}>
          {t('checklist.dismiss')}
        </Button>
      </div>
      <ol className="divide-y">
        {ONBOARDING_STEPS.map((step) => {
          const finished = info.done[step];
          return (
            <li key={step} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <div className="flex min-w-0 grow basis-64 items-start gap-3">
                {finished ? (
                  <span
                    aria-hidden
                    className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-success text-on-fill"
                  >
                    <Check className="size-3" strokeWidth={3} />
                  </span>
                ) : (
                  // A dashed frame: nothing here yet.
                  <span
                    aria-hidden
                    className="mt-0.5 size-5 shrink-0 rounded-full border border-dashed border-fg-muted"
                  />
                )}
                <div className="min-w-0">
                  <p className={finished ? 'text-fg-secondary' : 'font-medium'}>
                    {t(`checklist.${step}.title`)}
                    <span className="sr-only">
                      {' · '}
                      {finished ? t('checklist.done') : t('checklist.notDone')}
                    </span>
                  </p>
                  {!finished && (
                    <p className="text-sm text-fg-muted">{t(`checklist.${step}.description`)}</p>
                  )}
                </div>
              </div>
              {!finished && (
                <div className="flex items-center gap-1 pl-8 sm:pl-0">{actions[step]}</div>
              )}
            </li>
          );
        })}
      </ol>
      {error && (
        <div className="border-t px-4 py-3">
          <ErrorMessage>{error}</ErrorMessage>
        </div>
      )}
    </section>
  );
}
