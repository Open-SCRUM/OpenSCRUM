import {
  CONFIDENCE_VALUES,
  isConfidenceConcern,
  type ConfidenceValue,
  type ConfidenceVoteState,
  type TrackerProvider,
} from '@openscrum/shared';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Eye,
  Hand,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useLiveSocket } from '@/lib/live-socket';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '../../api.ts';
import { useFormat } from '../../i18n/index.ts';
import { ErrorMessage } from '../../ui.tsx';
import { ActionItemRow } from '../actions/ActionItemRow.tsx';
import { SendControls } from '../actions/Sending.tsx';
import { Observers } from '../planning/Observers.tsx';
import { ParticipantTiles } from '../meeting/stage/ParticipantTiles.tsx';
import { progressCount, StageProgress } from '../meeting/stage/StageProgress.tsx';

/**
 * Call-to-action card shown at the end of planning or capacity planning before
 * a confidence vote has been started.
 */
export function StartConfidenceVoteCard({
  onStart,
  canStart,
  pending,
  error,
}: {
  onStart: () => void;
  canStart: boolean;
  pending: boolean;
  error?: string;
}) {
  const { t } = useTranslation('confidence');
  return (
    <div className="space-y-3 rounded-xl border border-hairline bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h3 className="flex items-center gap-2 font-semibold">
            <Hand aria-hidden className="size-4 text-fg-muted" />
            {t('panel.startTitle')}
          </h3>
          <p className="max-w-prose text-sm text-muted-foreground">{t('panel.startDescription')}</p>
        </div>
        {canStart && (
          <Button type="button" disabled={pending} onClick={onStart}>
            <Hand aria-hidden />
            {pending ? t('panel.starting') : t('panel.startButton')}
          </Button>
        )}
      </div>
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );
}

/**
 * Compact, live Fist of Five (1–5) sprint confidence vote widget.
 * Can be embedded at the end of Planning Poker or Capacity Planning, or shown
 * full-page for a standalone confidence check.
 */
export function ConfidenceVotePanel({
  voteId,
  compact = false,
  showFullViewLink = false,
}: {
  voteId: string;
  compact?: boolean;
  showFullViewLink?: boolean;
}) {
  const { t } = useTranslation('confidence');
  const format = useFormat();
  const idPrefix = useId();
  const { state, connected } = useLiveSocket<ConfidenceVoteState>(
    `/ws/confidence-votes/${voteId}`,
    `/api/confidence-votes/${voteId}`,
  );
  const [error, setError] = useState<string>();
  const [editingPrompt, setEditingPrompt] = useState(false);
  const [promptDraft, setPromptDraft] = useState('');
  const [riskText, setRiskText] = useState('');
  const [addingRisk, setAddingRisk] = useState(false);
  const [actionTitle, setActionTitle] = useState('');
  const [addingAction, setAddingAction] = useState(false);
  const [promotingId, setPromotingId] = useState<string | null>(null);

  if (state === undefined) return null;
  if (state === null) {
    return (
      <p className="text-sm text-muted-foreground">{t('panel.notFound')}</p>
    );
  }

  const base = `/api/confidence-votes/${voteId}`;
  const send = async (method: 'POST' | 'DELETE', path: string, body?: object) => {
    setError(await errorMessage(api(method, `${base}${path}`, body)));
  };

  const userId = state.viewerId;
  const readOnly = state.archived;
  const guest = state.viewerIsGuest;
  const facilitating = !readOnly && state.canFacilitate;
  const observing = (id: string) => state.observers.includes(id);
  const votesHere = !observing(userId);
  const voteOf = (id: string) => state.votes.find((v) => v.userId === id);
  const myVote = voteOf(userId)?.value ?? null;
  const voterVotes = state.revealed
    ? state.votes
    : state.votes.filter((v) => !observing(v.userId));
  const people = [
    ...state.participants,
    ...voterVotes.filter((v) => !state.participants.some((p) => p.userId === v.userId)),
  ].filter((person) => !observing(person.userId) || voterVotes.some((v) => v.userId === person.userId));
  const voters = Math.max(people.length, voterVotes.length);

  const promptText = state.prompt.trim() || t('defaultPrompt');
  const concerns = state.revealed
    ? state.votes
        .filter((v): v is typeof v & { value: ConfidenceValue } => v.value !== null && isConfidenceConcern(v.value))
        .sort((a, b) => a.value - b.value || a.name.localeCompare(b.name))
    : [];
  const sortedRevealed = state.revealed
    ? [...state.votes].sort((a, b) => (a.value ?? 99) - (b.value ?? 99) || a.name.localeCompare(b.name))
    : [];

  const personMarks = (person: { userId: string; guest: boolean }) =>
    (person.guest || (state.facilitated && person.userId === state.facilitatorId)) && (
      <>
        {person.guest && (
          <Badge variant="secondary" className="shrink-0">
            {t('results.guestBadge')}
          </Badge>
        )}
        {state.facilitated && person.userId === state.facilitatorId && (
          <Badge variant="outline" className="shrink-0">
            {t('results.hostBadge')}
          </Badge>
        )}
      </>
    );

  const handleSavePrompt = async (event: React.FormEvent) => {
    event.preventDefault();
    const failure = await errorMessage(api('POST', `${base}/prompt`, { prompt: promptDraft }));
    setError(failure);
    if (!failure) setEditingPrompt(false);
  };

  const handleAddRisk = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = riskText.trim();
    if (!trimmed) return;
    setAddingRisk(true);
    const failure = await errorMessage(api('POST', `${base}/risks`, { text: trimmed }));
    setError(failure);
    setAddingRisk(false);
    if (!failure) setRiskText('');
  };

  const handlePromoteRisk = async (riskId: string) => {
    setPromotingId(riskId);
    const failure = await errorMessage(api('POST', `${base}/risks/${riskId}/promote`, {}));
    setError(failure);
    setPromotingId(null);
  };

  const handleAddAction = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = actionTitle.trim();
    if (!trimmed) return;
    setAddingAction(true);
    const failure = await errorMessage(api('POST', `${base}/actions`, { title: trimmed }));
    setError(failure);
    setAddingAction(false);
    if (!failure) setActionTitle('');
  };

  const handleSendAction = async (actionId: string, provider: TrackerProvider) => {
    setError(await errorMessage(api('POST', `${base}/actions/${actionId}/send`, { provider })));
  };

  return (
    <section
      aria-labelledby={`${idPrefix}-heading`}
      className={cn(
        'space-y-5 rounded-xl border border-hairline bg-card',
        compact ? 'p-4 sm:p-5' : 'p-5 sm:p-6',
      )}
    >
      {/* Header: title, round badge, prompt */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={`${idPrefix}-heading`} className="flex items-center gap-2 font-semibold">
              <Hand aria-hidden className="size-4 text-fg-muted" />
              {t('title')}
            </h2>
            <Badge variant="secondary" className="figures">
              {t('panel.round', { round: state.round })}
            </Badge>
            {!connected && <Badge variant="outline">{t('panel.reconnecting')}</Badge>}
          </div>
          <div className="flex items-center gap-2">
            {facilitating && !editingPrompt && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setPromptDraft(state.prompt);
                  setEditingPrompt(true);
                }}
              >
                <Pencil aria-hidden className="size-3.5" />
                {t('panel.editPrompt')}
              </Button>
            )}
            {showFullViewLink && !guest && (
              <Button asChild variant="ghost" size="sm">
                <Link to={`/confidence-votes/${voteId}`}>
                  {t('panel.openStandalone')}
                  <ArrowUpRight aria-hidden className="size-3.5" />
                </Link>
              </Button>
            )}
          </div>
        </div>

        {editingPrompt ? (
          <form className="flex flex-wrap items-end gap-2" onSubmit={handleSavePrompt}>
            <div className="min-w-0 flex-1 space-y-1">
              <Label htmlFor={`${idPrefix}-prompt`}>{t('panel.promptLabel')}</Label>
              <Input
                id={`${idPrefix}-prompt`}
                value={promptDraft}
                maxLength={300}
                placeholder={t('defaultPrompt')}
                onChange={(event) => setPromptDraft(event.target.value)}
                autoFocus
              />
            </div>
            <Button type="submit" size="sm">
              {t('panel.savePrompt')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditingPrompt(false)}>
              {t('cancel', { ns: 'common' })}
            </Button>
          </form>
        ) : (
          <p className="text-sm text-fg-secondary">{promptText}</p>
        )}
      </div>

      {readOnly && (
        <Alert role="status">
          <AlertDescription>{t('panel.archived')}</AlertDescription>
        </Alert>
      )}

      <ErrorMessage>{error}</ErrorMessage>

      {/* Voting or Revealed stage */}
      {!state.revealed ? (
        <div className="space-y-4">
          {!readOnly && votesHere ? (
            <div className="space-y-2">
              <div
                role="group"
                aria-label={t('scale.groupLabel')}
                className="grid grid-cols-5 gap-2"
              >
                {CONFIDENCE_VALUES.map((score) => {
                  const selected = myVote === score;
                  const label = t(`scale.${score}`);
                  return (
                    <button
                      key={score}
                      type="button"
                      aria-pressed={selected}
                      aria-label={t('scale.buttonLabel', { score, label })}
                      onClick={() => send('POST', '/vote', { value: score })}
                      className={cn(
                        'flex min-h-16 flex-col items-center justify-center gap-0.5 rounded-lg border px-2 py-2 text-center transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-18',
                        selected
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-hairline bg-panel text-fg hover:border-fg-muted',
                      )}
                    >
                      <span className="figures text-xl font-semibold leading-none">{score}</span>
                      <span
                        className={cn(
                          'line-clamp-2 text-[11px] leading-tight',
                          selected ? 'text-primary-foreground/90' : 'text-fg-muted',
                        )}
                      >
                        {label}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p aria-live="polite" className="text-sm text-fg-muted">
                {myVote !== null
                  ? t('panel.yourVote', { score: myVote, label: t(`scale.${myVote}`) })
                  : t('panel.pickVote')}
              </p>
            </div>
          ) : (
            !readOnly && <p className="text-sm text-fg-muted">{t('panel.observing')}</p>
          )}

          <ParticipantTiles
            people={people.map((person) => ({
              userId: person.userId,
              name: person.name,
              done: Boolean(voteOf(person.userId)),
              marks: personMarks(person),
            }))}
            you={userId}
            presenting={false}
            label={t('panel.votersLabel')}
            doneLabel={t('panel.voted')}
            pendingLabel={t('panel.thinking')}
          />

          <StageProgress done={voterVotes.length} total={voters} presenting={false}>
            <Trans
              t={t}
              i18nKey="panel.votedOf"
              count={voterVotes.length}
              values={{ total: voters }}
              components={{ count: progressCount }}
            />
          </StageProgress>

          <Observers
            people={state.participants}
            observers={state.observers}
            you={userId}
            canChooseOwn={!readOnly}
            canChooseAny={facilitating}
            presenting={false}
            onChange={(role, personId) => send('POST', '/role', { role, personId })}
          />

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {facilitating ? (
              <Button
                type="button"
                disabled={voterVotes.length === 0}
                onClick={() => send('POST', '/reveal')}
              >
                <Eye aria-hidden />
                {t('panel.reveal')}
              </Button>
            ) : (
              !readOnly && (
                <p className="text-sm text-muted-foreground">{t('panel.waitingForHost')}</p>
              )
            )}
          </div>
        </div>
      ) : (
        /* Revealed results */
        <div className="space-y-4">
          {state.stats && state.stats.count > 0 ? (
            <div className="grid gap-4 sm:grid-cols-[auto_1fr] sm:items-center rounded-lg border border-hairline bg-panel p-4">
              <div className="space-y-0.5 pr-4 sm:border-r sm:border-hairline">
                <p className="text-xs font-medium uppercase tracking-wide text-fg-muted">
                  {t('results.averageLabel')}
                </p>
                <p className="figures text-3xl font-semibold tracking-tight">
                  {t('results.average', {
                    average: format.number(state.stats.average ?? 0, { maximumFractionDigits: 1 }),
                  })}
                </p>
                <p className="text-xs text-fg-muted">
                  {t('results.votesCount', { count: state.stats.count })}
                </p>
              </div>

              {/* 5-bar compact spread distribution */}
              <div
                aria-label={t('results.spreadLabel')}
                className="space-y-1.5"
              >
                {([5, 4, 3, 2, 1] as const).map((score) => {
                  const count = state.stats!.spread[score];
                  const pct = state.stats!.count > 0 ? Math.round((count / state.stats!.count) * 100) : 0;
                  const low = isConfidenceConcern(score);
                  return (
                    <div key={score} className="flex items-center gap-2 text-xs">
                      <span className="figures w-4 shrink-0 text-right font-medium text-fg-secondary">
                        {score}
                      </span>
                      <div
                        className="h-2.5 flex-1 overflow-hidden rounded-full bg-raised"
                        aria-label={t('results.spreadBar', { score, count })}
                      >
                        <div
                          className={cn(
                            'h-full rounded-full transition-[width] duration-200',
                            low ? 'bg-destructive' : 'bg-primary',
                          )}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="figures w-6 shrink-0 text-fg-muted">{count}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t('results.noVotes')}</p>
          )}

          {/* Concerns callout (votes 1-2) */}
          {concerns.length > 0 ? (
            <div
              role="region"
              aria-labelledby={`${idPrefix}-concerns`}
              className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3.5"
            >
              <div className="space-y-0.5">
                <h3
                  id={`${idPrefix}-concerns`}
                  className="flex items-center gap-1.5 text-sm font-semibold text-destructive"
                >
                  <AlertTriangle aria-hidden className="size-4 shrink-0" />
                  {t('results.concernsTitle', { count: concerns.length })}
                </h3>
                <p className="text-xs text-fg-secondary">{t('results.concernsHint')}</p>
              </div>
              <ul className="space-y-1.5">
                {concerns.map((item) => (
                  <li
                    key={item.userId}
                    className="flex flex-wrap items-center justify-between gap-2 text-sm"
                  >
                    <span className="flex items-center gap-2">
                      <Badge variant="destructive" className="figures">
                        {item.value}
                      </Badge>
                      <span className="font-medium wrap-anywhere">{item.name}</span>
                      {item.guest && <Badge variant="secondary">{t('results.guestBadge')}</Badge>}
                    </span>
                    {!guest && !readOnly && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setActionTitle(
                            t('results.concernActionPrefill', { name: item.name, score: item.value }),
                          )
                        }
                      >
                        <Plus aria-hidden className="size-3.5" />
                        {t('results.promoteConcern')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            state.stats &&
            state.stats.count > 0 && (
              <p className="flex items-center gap-1.5 text-sm text-success-text">
                <CheckCircle2 aria-hidden className="size-4 shrink-0" />
                {t('results.noConcerns')}
              </p>
            )
          )}

          {/* Individual votes */}
          {sortedRevealed.length > 0 && (
            <div className="space-y-1.5">
              <h3 className="text-xs font-medium uppercase tracking-wide text-fg-muted">
                {t('results.votersHeading')}
              </h3>
              <ul className="flex flex-wrap gap-2">
                {sortedRevealed.map((ballot) => {
                  const concern = ballot.value !== null && isConfidenceConcern(ballot.value);
                  return (
                    <li
                      key={ballot.userId}
                      className={cn(
                        'inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-sm',
                        concern
                          ? 'border-destructive/50 bg-destructive/5'
                          : 'border-hairline bg-panel',
                      )}
                    >
                      <span
                        className={cn(
                          'figures inline-grid size-5 place-items-center rounded text-xs font-semibold',
                          concern
                            ? 'bg-destructive text-destructive-foreground'
                            : 'bg-raised text-fg',
                        )}
                      >
                        {ballot.value}
                      </span>
                      <span className="wrap-anywhere">{ballot.name}</span>
                      {concern && (
                        <Badge variant="destructive" className="text-[10px]">
                          {t('results.concernBadge')}
                        </Badge>
                      )}
                      {ballot.guest && <Badge variant="secondary">{t('results.guestBadge')}</Badge>}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {facilitating && (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={() => send('POST', '/revote')}>
                <RotateCcw aria-hidden />
                {t('panel.revote')}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Brief risk notes */}
      <div className="space-y-3 border-t border-hairline pt-4">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold">{t('risks.heading')}</h3>
          <p className="text-xs text-muted-foreground">{t('risks.hint')}</p>
        </div>

        {!readOnly && (
          <form className="flex flex-wrap gap-2" onSubmit={handleAddRisk}>
            <Label htmlFor={`${idPrefix}-risk`} className="sr-only">
              {t('risks.label')}
            </Label>
            <Input
              id={`${idPrefix}-risk`}
              className="min-w-0 flex-1"
              maxLength={500}
              value={riskText}
              placeholder={t('risks.placeholder')}
              onChange={(event) => setRiskText(event.target.value)}
            />
            <Button type="submit" variant="outline" size="sm" disabled={addingRisk || !riskText.trim()}>
              <Plus aria-hidden className="size-3.5" />
              {t('risks.add')}
            </Button>
          </form>
        )}

        {state.risks.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('risks.empty')}</p>
        ) : (
          <ul className="divide-y rounded-lg border border-hairline bg-panel">
            {state.risks.map((risk) => (
              <li key={risk.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2.5 text-sm">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="wrap-anywhere">{risk.text}</p>
                  <p className="text-xs text-muted-foreground">
                    {t('risks.by', { author: risk.authorName })}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {risk.actionId ? (
                    <Badge variant="secondary" className="gap-1">
                      <Check aria-hidden className="size-3" />
                      {t('risks.promoted')}
                    </Badge>
                  ) : (
                    !guest &&
                    !readOnly && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={promotingId === risk.id}
                        aria-label={t('risks.promoteLabel', { text: risk.text })}
                        onClick={() => handlePromoteRisk(risk.id)}
                      >
                        <Plus aria-hidden className="size-3.5" />
                        {t('risks.promote')}
                      </Button>
                    )
                  )}
                  {risk.canDelete && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('risks.remove')}
                      onClick={() => send('DELETE', `/risks/${risk.id}`)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Team action items */}
      {(!guest || state.actionItems.length > 0) && (
        <div className="space-y-3 border-t border-hairline pt-4">
          <h3 className="text-sm font-semibold">{t('actions.heading')}</h3>

          {!guest && !readOnly && (
            <form className="flex flex-wrap gap-2" onSubmit={handleAddAction}>
              <Label htmlFor={`${idPrefix}-action`} className="sr-only">
                {t('actions.addLabel')}
              </Label>
              <Input
                id={`${idPrefix}-action`}
                className="min-w-0 flex-1"
                maxLength={200}
                value={actionTitle}
                placeholder={t('actions.addPlaceholder')}
                onChange={(event) => setActionTitle(event.target.value)}
              />
              <Button type="submit" variant="outline" size="sm" disabled={addingAction || !actionTitle.trim()}>
                <Plus aria-hidden className="size-3.5" />
                {t('actions.add')}
              </Button>
            </form>
          )}

          {state.actionItems.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('actions.empty')}</p>
          ) : (
            <ul className="divide-y rounded-lg border border-hairline bg-panel">
              {state.actionItems.map((item) => (
                <ActionItemRow
                  key={item.id}
                  item={item}
                  owners={state.actionOwners}
                  canChange={!guest && !readOnly}
                  onError={setError}
                >
                  {!guest && !readOnly && (
                    <SendControls
                      item={item}
                      sendTo={state.sendTo}
                      onSend={(provider) => handleSendAction(item.id, provider)}
                    />
                  )}
                </ActionItemRow>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
