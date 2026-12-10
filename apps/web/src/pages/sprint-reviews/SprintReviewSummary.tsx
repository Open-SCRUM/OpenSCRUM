import { trackerNames, type SprintGoalOutcome, type SprintReviewReaction, type TrackerProvider } from '@openscrum/shared';
import { Check, ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { api } from '../../api.ts';
import { SummaryExport } from '../../components/SummaryExport.tsx';
import { ErrorMessage } from '../../ui.tsx';

type Summary = {
  name: string;
  sprintName: string | null;
  sprintGoal: string;
  goalOutcome: SprintGoalOutcome | null;
  goalNotes: string;
  items: {
    title: string;
    source: TrackerProvider | null;
    key: string | null;
    url: string | null;
    presenter: string | null;
    demoed: boolean;
    reactions: { reaction: SprintReviewReaction; count: number }[];
    feedback: {
      authorName: string;
      isGuest: boolean;
      text: string;
      promotedToAction: boolean;
      sent: { provider: TrackerProvider; key: string; url: string } | null;
    }[];
  }[];
  actions: {
    title: string;
    owner: string | null;
    done: boolean;
    sent: { provider: TrackerProvider; key: string; url: string } | null;
  }[];
  text: string;
};

const outcomeBadgeStyle: Record<SprintGoalOutcome, string> = {
  met: 'border-transparent bg-success-soft text-success-text',
  'partially-met': 'border-transparent bg-warning-soft text-warning-text',
  missed: 'border-transparent bg-danger-soft text-danger-text',
};

/**
 * The summary of a Sprint review: sprint goal outcome and notes, demoed items
 * with presenters, reactions and stakeholder feedback, and agreed action items,
 * ready to copy as text, download as Markdown or PDF, or publish to Confluence.
 */
export function SprintReviewSummary({ id, version }: { id: string; version: string }) {
  const { t } = useTranslation('sprint-reviews');
  const base = `/api/sprint-reviews/${id}`;
  const [summary, setSummary] = useState<Summary>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<Summary>('GET', `${base}/summary`).then(setSummary, (failure: Error) => setError(failure.message));
  }, [base, version]);

  if (error) return <ErrorMessage>{error}</ErrorMessage>;
  if (!summary) return null;

  return (
    <section aria-labelledby="summary-heading" className="max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div>
          <h2 id="summary-heading" className="text-xl font-semibold">
            {t('summary.title')}
          </h2>
          {summary.sprintName && (
            <p className="text-sm text-muted-foreground">{t('summary.sprint', { name: summary.sprintName })}</p>
          )}
        </div>
        <SummaryExport base={base} text={summary.text} markdown={`${base}/summary.md`} />
      </div>

      {/* Sprint goal outcome */}
      <div className="space-y-2 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{t('goal.heading')}</h3>
          {summary.goalOutcome ? (
            <Badge variant="secondary" className={outcomeBadgeStyle[summary.goalOutcome]}>
              {t(`goal.outcomes.${summary.goalOutcome}`)}
            </Badge>
          ) : (
            <span className="text-sm text-muted-foreground">{t('goal.notRecorded')}</span>
          )}
        </div>
        {summary.sprintGoal && <p className="text-sm font-medium wrap-anywhere">{summary.sprintGoal}</p>}
        {summary.goalNotes && (
          <p className="text-sm whitespace-pre-wrap text-muted-foreground wrap-anywhere">{summary.goalNotes}</p>
        )}
      </div>

      {/* Demo agenda items */}
      <div className="space-y-3">
        <h3 className="font-semibold">{t('agenda.heading')}</h3>
        {summary.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('agenda.empty')}</p>
        ) : (
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {summary.items.map((item, index) => (
              <li key={index} className="space-y-2 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="font-medium wrap-anywhere">{item.title}</p>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {item.key &&
                        (item.url ? (
                          <a
                            className="inline-flex items-center gap-1 font-semibold text-brand-text underline underline-offset-2"
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {item.key}
                            <ExternalLink className="size-3" aria-hidden />
                          </a>
                        ) : (
                          <span className="font-semibold">{item.key}</span>
                        ))}
                      {item.presenter && <span>{t('agenda.presenterLabel', { name: item.presenter })}</span>}
                    </div>
                  </div>
                  <Badge variant="secondary" className={cn(item.demoed && 'bg-success-soft text-success-text')}>
                    {item.demoed ? t('agenda.demoed') : t('agenda.notDemoed')}
                  </Badge>
                </div>

                {item.reactions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {item.reactions.map((entry) => (
                      <Badge key={entry.reaction} variant="outline" className="text-xs">
                        {t(`reactions.${entry.reaction}`)} ({entry.count})
                      </Badge>
                    ))}
                  </div>
                )}

                {item.feedback.length > 0 && (
                  <ul className="space-y-1.5 border-l-2 border-hairline pl-3 text-sm">
                    {item.feedback.map((note, noteIndex) => (
                      <li key={noteIndex} className="space-y-0.5">
                        <p className="wrap-anywhere">
                          <span className="font-medium">{note.authorName}</span>
                          {note.isGuest && (
                            <span className="ml-1.5 text-xs text-muted-foreground">({t('guestBadge')})</span>
                          )}
                          <span className="mx-1.5 text-muted-foreground">—</span>
                          {note.text}
                        </p>
                        {(note.promotedToAction || note.sent) && (
                          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            {note.promotedToAction && <span>{t('feedback.addedToActions')}</span>}
                            {note.sent && (
                              <a
                                href={note.sent.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-brand-text underline underline-offset-2"
                              >
                                {t('feedback.createdInTracker', {
                                  tracker: trackerNames[note.sent.provider],
                                  key: note.sent.key,
                                })}
                                <ExternalLink className="size-3" aria-hidden />
                              </a>
                            )}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Action items */}
      <div className="space-y-3">
        <h3 className="font-semibold">{t('actions.heading')}</h3>
        {summary.actions.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('actions.empty')}</p>
        ) : (
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {summary.actions.map((action, index) => (
              <li key={index} className="flex items-start gap-2.5 p-3 text-sm">
                <Check aria-hidden className={cn('mt-0.5 size-4 shrink-0', !action.done && 'invisible')} />
                <div className="min-w-0 flex-1">
                  <span className={cn('wrap-anywhere', action.done && 'text-muted-foreground line-through')}>
                    {action.title}
                  </span>
                  {action.owner && <span className="ml-2 text-muted-foreground">— {action.owner}</span>}
                </div>
                {action.sent && (
                  <a
                    href={action.sent.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-brand-text underline underline-offset-2"
                  >
                    {action.sent.key}
                    <ExternalLink className="size-3" aria-hidden />
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
