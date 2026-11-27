import {
  DEFAULT_STANDUP_QUESTIONS,
  MAX_STANDUP_ANSWER_LENGTH,
  trackerNames,
  type StandupIssue,
  type StandupPerson as Person,
} from '@openscrum/shared';
import { ArrowDown, Check, ExternalLink, Mic } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { initials } from '../../organisation.ts';
import { BLOCKER_FIELD_ID } from './StandupBlockers.tsx';
import { useStandupText } from './useStandupText.ts';

/** How long after the last key press what someone wrote is saved. Leaving the box saves it at once. */
const SAVE_AFTER_MS = 1200;
/** The built-in question about blockers, as it is kept: the last of the defaults. */
const BLOCKERS_QUESTION = DEFAULT_STANDUP_QUESTIONS.at(-1);

/**
 * The person's own answers, one box per question. They are saved as they are
 * written, so nothing is lost by moving on to the next person.
 */
function AnswerForm({
  questions,
  saved,
  onSave,
}: {
  questions: string[];
  /** What the server has: one answer per question, or null if nothing is written yet. */
  saved: string[] | null;
  onSave: (answers: string[]) => Promise<string | undefined>;
}) {
  const { t } = useTranslation('standups');
  const text = useStandupText();
  const id = useId();
  const savedAnswers = questions.map((_, index) => saved?.[index] ?? '');
  // undefined while you have not changed anything, so what is on the server shows.
  const [draft, setDraft] = useState<string[]>();
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const [failure, setFailure] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(draft);
  latest.current = draft;

  // Once the server has what was written, the boxes go back to showing the server's.
  const savedKey = JSON.stringify(savedAnswers);
  useEffect(() => {
    if (draft && JSON.stringify(draft) === savedKey) setDraft(undefined);
  }, [draft, savedKey]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const save = async () => {
    clearTimeout(timer.current);
    const answers = latest.current;
    if (!answers || JSON.stringify(answers) === savedKey) return;
    setStatus('saving');
    const problem = await onSave(answers);
    setFailure(problem);
    setStatus(problem ? 'failed' : 'saved');
  };

  const shown = draft ?? savedAnswers;

  return (
    <div className="space-y-3">
      {questions.map((question, index) =>
        // Blockers are written once, in the day's list of blockers, where they
        // can become action items. The built-in question points there instead
        // of taking its own copy; an answer already written to it stays editable.
        question === BLOCKERS_QUESTION && !savedAnswers[index] ? (
          <div key={index} className="space-y-1.5">
            <p className="text-sm font-medium">{text.question(question)}</p>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                const field = document.getElementById(BLOCKER_FIELD_ID);
                const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                field?.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
                field?.focus({ preventScroll: true });
              }}
            >
              <ArrowDown />
              {t('person.raiseBlocker')}
            </Button>
          </div>
        ) : (
        <div key={index} className="space-y-1.5">
          <Label htmlFor={`${id}-${index}`}>{text.question(question)}</Label>
          <Textarea
            id={`${id}-${index}`}
            className="max-h-60 min-h-16"
            maxLength={MAX_STANDUP_ANSWER_LENGTH}
            value={shown[index]}
            onChange={(event) => {
              setDraft(shown.map((answer, at) => (at === index ? event.target.value : answer)));
              setStatus('idle');
              clearTimeout(timer.current);
              timer.current = setTimeout(save, SAVE_AFTER_MS);
            }}
            onBlur={save}
          />
        </div>
        ),
      )}
      <p role="status" className="min-h-5 text-sm text-muted-foreground">
        {status === 'saving' && t('person.saving')}
        {status === 'saved' && (
          <span className="inline-flex items-center gap-1">
            <Check aria-hidden className="size-3.5" />
            {t('person.saved')}
          </span>
        )}
        {status === 'failed' && <span className="text-destructive">{failure}</span>}
      </p>
    </div>
  );
}

const sameIssue = (a: StandupIssue, b: StandupIssue) => a.provider === b.provider && a.id === b.id;

/**
 * The person's issues in progress. The ones they ticked to mention are always
 * listed, even if the tracker no longer has them in progress. Only the person
 * themselves can tick.
 */
function Issues({
  person,
  available,
  canTick,
  onTick,
  showTracker,
}: {
  person: Person;
  available: StandupIssue[];
  canTick: boolean;
  onTick: (issue: StandupIssue, picked: boolean) => void;
  /** Whether to say which tracker an issue is from, for an organisation with both. */
  showTracker: boolean;
}) {
  const { t } = useTranslation('standups');
  const ticked = person.issues;
  const listed = [
    ...ticked.map((issue): StandupIssue => issue),
    ...available.filter((issue) => !ticked.some((pick) => sameIssue(pick, issue))),
  ];

  if (listed.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('person.noIssues')}</p>;
  }
  return (
    <ul className="space-y-1.5">
      {listed.map((issue) => {
        const picked = ticked.some((pick) => sameIssue(pick, issue));
        return (
          <li key={`${issue.provider}:${issue.id}`} className="flex items-start gap-2 text-sm">
            {canTick ? (
              <Checkbox
                className="mt-0.5"
                checked={picked}
                aria-label={t('person.mention', { key: issue.key })}
                onCheckedChange={(checked) => onTick(issue, checked === true)}
              />
            ) : (
              <Check
                aria-hidden
                className={cn('mt-0.5 size-4 shrink-0 text-primary', !picked && 'invisible')}
              />
            )}
            <span className={cn('min-w-0', !picked && !canTick && 'text-muted-foreground')}>
              {!canTick && picked && <span className="sr-only">{t('person.mentioning')} </span>}
              <a
                href={issue.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline"
              >
                {issue.key}
                <ExternalLink aria-hidden className="size-3" />
                <span className="sr-only">
                  {showTracker
                    ? t('person.opensIssueIn', { tracker: trackerNames[issue.provider] })
                    : t('person.opensIssue')}
                </span>
              </a>{' '}
              <span className="wrap-anywhere">{issue.title}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * One person in the stand-up: their answers on the left, their issues from the
 * tracker beside them. While the live stand-up is on, whoever is speaking is
 * highlighted for everyone.
 */
export function StandupPersonCard({
  person,
  questions,
  speaking,
  editable,
  issues,
  showTracker,
  onSaveAnswers,
  onTick,
}: {
  person: Person;
  questions: string[];
  speaking: boolean;
  /** Whether this card is the viewer's own, on a day that can still be changed. */
  editable: boolean;
  /**
   * The person's issues in progress, or undefined for no issues column at all:
   * there is no tracker connection, or this is a day that is over.
   */
  issues: StandupIssue[] | undefined;
  showTracker: boolean;
  onSaveAnswers: (answers: string[]) => Promise<string | undefined>;
  onTick: (issue: StandupIssue, picked: boolean) => void;
}) {
  const { t } = useTranslation('standups');
  const text = useStandupText();
  const ref = useRef<HTMLLIElement>(null);

  // The person whose turn it is comes into view, whatever the page is showing.
  useEffect(() => {
    if (!speaking) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    ref.current?.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
  }, [speaking]);

  const written = person.answers?.some((answer) => answer.trim()) ?? false;
  const showIssues = issues !== undefined || person.issues.length > 0;

  return (
    <li
      ref={ref}
      aria-current={speaking ? 'true' : undefined}
      className={cn(
        // 5rem from the top, of which the page's scroll-padding-top gives 4.5rem.
        'scroll-mt-2 rounded-lg border bg-card p-4 transition-colors',
        speaking && 'border-meeting bg-meeting-soft ring-1 ring-meeting',
      )}
    >
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span
          aria-hidden
          className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-xs font-semibold text-secondary-foreground"
        >
          {initials(person.name)}
        </span>
        <h3 className="min-w-0 font-semibold wrap-anywhere">{person.name}</h3>
        {person.here && (
          <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
            <span aria-hidden className="size-2 rounded-full bg-success" />
            {t('person.hereNow')}
          </span>
        )}
        {speaking && (
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-meeting px-2.5 py-1 text-sm font-medium text-on-fill">
            <Mic aria-hidden className="size-3.5" />
            {t('person.speaking')}
          </span>
        )}
      </div>

      <div className={cn('grid gap-5', showIssues && 'md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]')}>
        <div className="min-w-0">
          {editable ? (
            <AnswerForm questions={questions} saved={person.answers} onSave={onSaveAnswers} />
          ) : written ? (
            <dl className="space-y-3">
              {questions.map((question, index) => {
                const answer = person.answers?.[index]?.trim();
                return answer ? (
                  <div key={index}>
                    <dt className="text-sm font-medium text-muted-foreground">{text.question(question)}</dt>
                    <dd className="whitespace-pre-wrap wrap-anywhere">{answer}</dd>
                  </div>
                ) : null;
              })}
            </dl>
          ) : (
            <p className="text-muted-foreground">{t('person.noUpdate')}</p>
          )}
        </div>

        {showIssues && (
          <div className="min-w-0 space-y-2 md:border-l md:pl-5">
            <h4 className="text-sm font-medium text-muted-foreground">{t('person.inProgress')}</h4>
            <Issues
              person={person}
              available={issues ?? []}
              canTick={editable && issues !== undefined}
              onTick={onTick}
              showTracker={showTracker}
            />
          </div>
        )}
      </div>
    </li>
  );
}
