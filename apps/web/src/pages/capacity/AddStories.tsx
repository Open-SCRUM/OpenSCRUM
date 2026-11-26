import { trackerNames, type CapacityAddResult, type CapacitySession, type CapacitySessionStory, type CapacityState } from '@openscrum/shared';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { api } from '../../api.ts';
import { Button, ErrorMessage } from '../../ui.tsx';
import { useCapacityFormat } from './format.ts';

/**
 * Puts the stories a team agreed on in planning poker into the sprint or
 * cycle: pick a session of the team, then its stories that have an agreed
 * estimate and an issue in the tracker. The ones already in the sprint are
 * shown as added. Only shown to people who can add them, on a connection that
 * has write access.
 */
export function AddStories({ plan, onAdded }: { plan: CapacityState; onAdded: () => void }) {
  const { t } = useTranslation('capacity');
  const { format } = useCapacityFormat();
  // undefined while loading.
  const [sessions, setSessions] = useState<CapacitySession[]>();
  const [sessionId, setSessionId] = useState('');
  const [stories, setStories] = useState<CapacitySessionStory[]>();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  // Set when the sessions could not be loaded, so it is not mistaken for there being none.
  const [sessionsFailed, setSessionsFailed] = useState(false);

  const loadSessions = useCallback(() => {
    api<CapacitySession[]>('GET', `/api/capacity/plans/${plan.id}/sessions`).then(
      (found) => {
        setSessionsFailed(false);
        setSessions(found);
      },
      () => setSessionsFailed(true),
    );
  }, [plan.id]);
  useEffect(loadSessions, [loadSessions]);

  const loadStories = async (id: string) => {
    setSessionId(id);
    setStories(undefined);
    setPicked(new Set());
    setDone(undefined);
    setError(undefined);
    if (!id) return;
    try {
      const found = await api<CapacitySessionStory[]>('GET', `/api/capacity/plans/${plan.id}/sessions/${id}/stories`);
      setStories(found);
      setPicked(new Set(found.filter((story) => !story.added).map((story) => story.id)));
    } catch (failure) {
      setStories([]);
      setError((failure as Error).message);
    }
  };

  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const add = async () => {
    setPending(true);
    setError(undefined);
    setDone(undefined);
    try {
      const result = await api<CapacityAddResult>('POST', `/api/capacity/plans/${plan.id}/stories`, {
        sessionId,
        storyIds: [...picked],
      });
      onAdded();
      // Reading the session again clears the message, so it is shown afterwards.
      await loadStories(sessionId);
      setDone(
        result.added.length === 0
          ? t('poker.alreadyIn')
          : t('poker.done', { count: result.added.length, name: plan.name }),
      );
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(false);
    }
  };

  const toAdd = stories?.filter((story) => picked.has(story.id) && !story.added).length ?? 0;
  const selectId = 'capacity-session';

  return (
    <div className="space-y-4">
      {sessionsFailed && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {t('poker.loadFailed')}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setSessionsFailed(false);
                loadSessions();
              }}
            >
              {t('velocity.tryAgain')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {!sessionsFailed && sessions?.length === 0 && !error && (
        <p className="text-sm text-muted-foreground">
          {t('poker.noSessions')}
        </p>
      )}
      {sessions && sessions.length > 0 && (
        <div className="space-y-2">
          <Label htmlFor={selectId}>{t('poker.session')}</Label>
          <NativeSelect
            id={selectId}
            className="w-full sm:w-96"
            value={sessionId}
            onChange={(event) => loadStories(event.target.value)}
          >
            <option value="">{t('poker.chooseSession')}</option>
            {sessions.map((session) => (
              <option key={session.id} value={session.id}>
                {t('poker.sessionOption', { name: session.name, date: format.date(session.createdAt, { dateStyle: 'short' }) })}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}

      {stories?.length === 0 && !error && (
        <p className="text-sm text-muted-foreground">
          {t('poker.noneAddable', { tracker: plan.provider ? trackerNames[plan.provider] : t('theTracker') })}
        </p>
      )}
      {stories && stories.length > 0 && (
        <>
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {stories.map((story) => (
              <li key={story.id}>
                <label className={`flex items-start gap-3 px-3 py-2.5 ${story.added ? '' : 'cursor-pointer hover:bg-accent'}`}>
                  {story.added ? (
                    <span className="mt-0.5 size-4 shrink-0" aria-hidden />
                  ) : (
                    <Checkbox
                      className="mt-0.5"
                      checked={picked.has(story.id)}
                      onCheckedChange={() => toggle(story.id)}
                    />
                  )}
                  <span className="min-w-0 flex-1 text-sm">
                    <span className="font-semibold text-muted-foreground">{story.key}</span>{' '}
                    <span className="wrap-anywhere">{story.title}</span>
                    <span className="block text-muted-foreground">
                      {t(story.added ? 'poker.addedToSprint' : 'poker.agreedEstimate', { estimate: story.estimate })}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <Button type="button" disabled={pending || toAdd === 0} onClick={add}>
            {toAdd === 0 ? t('poker.nothingToAdd') : t('poker.add', { count: toAdd })}
          </Button>
        </>
      )}

      <ErrorMessage>{error}</ErrorMessage>
      {done && (
        <Alert role="status">
          <AlertDescription>{done}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
