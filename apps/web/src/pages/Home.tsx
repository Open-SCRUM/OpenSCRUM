import type { HomeInfo, HomeMeeting, LiveMeeting, OnboardingInfo } from '@openscrum/shared';
import { Lock } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { meetingSections, type MeetingType } from '../components/meeting-types.ts';
import { GettingStarted, showsChecklist } from '../components/onboarding/GettingStarted.tsx';
import { MeetingList, MeetingRow } from '../components/MeetingRow.tsx';
import { MeetingTile } from '../components/MeetingTile.tsx';
import { api } from '../api.ts';
import { useFormat, useLocale } from '../i18n';
import { initials, useOrganisation } from '../organisation.ts';
import { PageHeader } from '../ui.tsx';
import { AsyncBadge } from './retrospectives/AsyncMeeting.tsx';
import { useRetroText } from './retrospectives/useRetroText.ts';
import { useTeamLabel } from './teams/TeamControls.tsx';
import { useTeams } from './teams/useTeams.ts';

/** How often the page asks again who is in which meeting, while it is in view. */
const REFRESH_MS = 15_000;

/** The kinds of meeting, in the navigation's order, with the key of each one's name there. */
const kinds: [MeetingType, string][] = [
  ['planning', 'planning'],
  ['refinement', 'refinement'],
  ['sprint-review', 'sprintReviews'],
  ['retrospective', 'retrospectives'],
  ['health-check', 'healthChecks'],
  ['standup', 'standups'],
];

/** The name of a kind of meeting, as the navigation calls it. */
function useKindName() {
  const { t } = useTranslation('shell');
  return (type: MeetingType) => t(`nav.${kinds.find(([kind]) => kind === type)?.[1] ?? 'planning'}`);
}

/** "12 min", "1 hr 5 min", in the reader's language. */
function useDuration() {
  const { t } = useTranslation('home');
  const format = useFormat();
  const unit = (value: number, unit: 'hour' | 'minute') =>
    format.number(value, { style: 'unit', unit, unitDisplay: 'short' });
  return (minutes: number) => {
    if (minutes < 1) return t('live.justStarted');
    if (minutes < 60) return unit(minutes, 'minute');
    const rest = minutes % 60;
    return [unit(Math.floor(minutes / 60), 'hour'), rest > 0 ? unit(rest, 'minute') : '']
      .filter(Boolean)
      .join(' ');
  };
}

/** A meeting's status: a retrospective's step, privacy, and whether it is async. */
function Badges({ meeting }: { meeting: HomeMeeting }) {
  const { t } = useTranslation('meeting');
  const text = useRetroText();
  return (
    <>
      {meeting.phase && <Badge variant="secondary">{text.phase(meeting.phase)}</Badge>}
      {meeting.isPrivate && (
        <Badge variant="secondary" className="gap-1">
          <Lock aria-hidden className="size-3" />
          {t('privacy.badge')}
        </Badge>
      )}
      <AsyncBadge endsAt={meeting.asyncEndsAt} revealedAt={meeting.asyncRevealedAt} />
    </>
  );
}

/** Who is in a live meeting, as avatars and a count, and how long it has been going. */
function InTheMeeting({ meeting, now }: { meeting: LiveMeeting; now: number }) {
  const { t } = useTranslation('home');
  const format = useFormat();
  const { locale } = useLocale();
  const duration = useDuration();
  const people = meeting.participants;
  const names = new Intl.ListFormat(locale, { type: 'conjunction' }).format(
    people.map((person) => person.name),
  );
  const going = duration(Math.max(0, Math.floor((now - Date.parse(meeting.liveSince)) / 60_000)));

  return (
    <>
      <span className="sr-only">
        {t('live.summary', { count: people.length, names, duration: going })}
      </span>
      <span aria-hidden title={names} className="flex shrink-0 items-center gap-1.5">
        <span className="flex -space-x-1.5">
          {people.slice(0, 3).map((person) => (
            <span
              key={person.userId}
              // Ringed in the row's own colour, so overlapping discs stay apart, hovered or not.
              className="grid size-6 place-items-center rounded-full bg-hairline text-xs leading-none font-semibold text-fg ring-2 ring-card group-hover:ring-accent"
            >
              {initials(person.name)}
            </span>
          ))}
        </span>
        <span className="figures text-xs text-fg-secondary">{people.length}</span>
      </span>
      <span
        aria-hidden
        title={t('live.since', { time: format.time(meeting.liveSince) })}
        className="flex shrink-0 items-center gap-1.5 text-xs text-fg-muted"
      >
        {/* Running, as the timer chip in a meeting says it. */}
        <span data-meeting={meeting.type} className="size-1.5 rounded-full bg-meeting" />
        <span className="figures">{going}</span>
      </span>
    </>
  );
}

/** Nothing is live: say so, and offer to start each kind of meeting. */
function NothingLive() {
  const { t } = useTranslation('home');
  const kindName = useKindName();
  return (
    <div className="rounded-lg border border-dashed px-4 py-8 text-center">
      <p className="font-medium">{t('live.none')}</p>
      <p className="mx-auto mt-1 max-w-prose text-sm text-fg-muted">{t('live.noneHint')}</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {kinds.map(([type]) => (
          <Button key={type} asChild variant="outline" size="sm" className="pl-1.5">
            <Link to={meetingSections[type]}>
              <MeetingTile type={type} />
              {kindName(type)}
            </Link>
          </Button>
        ))}
      </div>
    </div>
  );
}

/**
 * The app's first page: what is happening now. The meetings someone is in at
 * the moment, then the latest of the rest, of every kind, for the person's
 * teams and the whole organisation (the server decides which; see home.ts).
 */
export function Home() {
  const { t } = useTranslation('home');
  const { organisation, canManage } = useOrganisation();
  const { locale } = useLocale();
  const { teams } = useTeams();
  const teamLabel = useTeamLabel(teams);
  const kindName = useKindName();
  // Set when coming here because a meeting was deleted.
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  // undefined while loading.
  const [info, setInfo] = useState<HomeInfo>();
  const [loadFailed, setLoadFailed] = useState(false);
  // When the page last heard, for how long each live meeting has been going.
  const [now, setNow] = useState(() => Date.now());
  // The getting-started checklist, for whoever can act on it. Undefined until
  // loaded, and for anyone else; if it cannot be loaded, it is just not shown.
  const [onboarding, setOnboarding] = useState<OnboardingInfo>();
  useEffect(() => {
    if (canManage) api<OnboardingInfo>('GET', '/api/onboarding').then(setOnboarding, () => {});
  }, [canManage]);

  const load = useCallback(
    () =>
      api<HomeInfo>('GET', '/api/home').then(
        (result) => {
          setInfo(result);
          setLoadFailed(false);
          setNow(Date.now());
        },
        () => setLoadFailed(true),
      ),
    [],
  );

  // Who is in a meeting changes all the time, so the page asks again while it
  // is in view, and as soon as it comes back into view.
  useEffect(() => {
    load();
    const refresh = () => {
      if (document.visibilityState === 'visible') load();
    };
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);

  const myTeams = teams.filter((team) => info?.teamIds.includes(team.id));
  const description =
    myTeams.length > 0
      ? t('descriptionTeams', {
          teams: new Intl.ListFormat(locale, { type: 'conjunction' }).format(
            myTeams.map((team) => team.name),
          ),
          organisation: organisation.name,
        })
      : t('descriptionAll', { organisation: organisation.name });

  const row = (meeting: HomeMeeting) => ({
    to: `${meetingSections[meeting.type]}/${meeting.id}`,
    name: meeting.name,
    kind: { type: meeting.type, label: kindName(meeting.type) },
    badges: <Badges meeting={meeting} />,
    team: teamLabel(meeting.teamId),
  });

  return (
    <>
      <PageHeader title={t('title')} description={description} />

      <div className="space-y-10">
        {notice && (
          <Alert role="status">
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        )}
        {loadFailed && !info && (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              {t('loadFailed')}
              <Button variant="outline" size="sm" onClick={() => load()}>
                {t('tryAgain')}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {canManage && showsChecklist(onboarding) && (
          <GettingStarted
            info={onboarding}
            onDismissed={() => setOnboarding({ ...onboarding, dismissed: true })}
          />
        )}

        {info && (
          <section aria-labelledby="live-heading" className="space-y-3">
            <h2 id="live-heading" className="flex items-baseline gap-2 font-semibold">
              {t('live.heading')}{' '}
              {info.live.length > 0 && (
                <span className="figures text-sm font-medium text-fg-muted">{info.live.length}</span>
              )}
            </h2>
            {info.live.length > 0 ? (
              <MeetingList>
                {info.live.map((meeting) => (
                  <MeetingRow
                    key={`${meeting.type}:${meeting.id}`}
                    {...row(meeting)}
                    meta={<InTheMeeting meeting={meeting} now={now} />}
                  />
                ))}
              </MeetingList>
            ) : (
              <NothingLive />
            )}
          </section>
        )}

        {info && (
          <section aria-labelledby="recent-heading" className="space-y-3">
            <h2 id="recent-heading" className="font-semibold">
              {t('recent.heading')}
            </h2>
            {info.recent.length > 0 ? (
              <MeetingList>
                {info.recent.map((meeting) => (
                  <MeetingRow
                    key={`${meeting.type}:${meeting.id}`}
                    {...row(meeting)}
                    date={{ at: meeting.startedAt }}
                  />
                ))}
              </MeetingList>
            ) : (
              <div className="rounded-lg border border-dashed px-4 py-10 text-center text-muted-foreground">
                <p>{info.live.length > 0 ? t('recent.noOthers') : t('recent.none')}</p>
                {/* Meetings start from the stories in a tracker, for whoever can connect one. */}
                {canManage && onboarding && !onboarding.done.tracker && (
                  <p className="mt-1 text-sm text-fg-muted">
                    <Trans
                      t={t}
                      i18nKey="recent.connectTracker"
                      components={{
                        a: (
                          <Link
                            className="text-brand-text underline underline-offset-4"
                            to="/settings#trackers"
                          />
                        ),
                      }}
                    />
                  </p>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </>
  );
}
