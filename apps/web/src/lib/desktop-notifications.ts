import type { HomeInfo } from '@openscrum/shared';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { api } from '../api.ts';
import { meetingSections } from '../components/meeting-types.ts';
import { isDesktopApp, notifyDesktop, useDesktopNotificationPrefs } from './desktop.ts';

/** How often the desktop shell checks `/api/home` for newly started meetings or closing async sessions. */
const POLL_INTERVAL_MS = 30_000;
/** Notify when an open async session has this many minutes (or fewer) remaining. */
const ASYNC_CLOSING_SOON_MS = 30 * 60_000;

/**
 * Watches for newly started live meetings and closing-soon async sessions while
 * running inside the Tauri desktop app, sending native notifications when the
 * user has turned them on under Account. Completely inert in regular browsers.
 */
export function useDesktopNotificationWatcher() {
  const { t } = useTranslation('account');
  const prefs = useDesktopNotificationPrefs();
  const { pathname } = useLocation();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const initializedRef = useRef(false);
  const seenLiveRef = useRef(new Set<string>());
  const notifiedClosingRef = useRef(new Set<string>());

  const active = isDesktopApp() && prefs.enabled && (prefs.meetingStarted || prefs.asyncClosingSoon);

  useEffect(() => {
    if (!active) {
      initializedRef.current = false;
      seenLiveRef.current.clear();
      return;
    }

    let stopped = false;

    const poll = async () => {
      let info: HomeInfo;
      try {
        info = await api<HomeInfo>('GET', '/api/home');
      } catch {
        return;
      }
      if (stopped) return;

      const currentLiveKeys = new Set<string>();
      for (const meeting of info.live) {
        const key = `${meeting.type}:${meeting.id}`;
        currentLiveKeys.add(key);
        if (initializedRef.current && prefs.meetingStarted && !seenLiveRef.current.has(key)) {
          const path = `${meetingSections[meeting.type]}/${meeting.id}`;
          if (pathnameRef.current !== path) {
            void notifyDesktop('meetingStarted', {
              title: t('desktop.notifications.events.meetingStartedTitle'),
              body: t('desktop.notifications.events.meetingStartedBody', { name: meeting.name }),
              path,
            });
          }
        }
      }
      seenLiveRef.current = currentLiveKeys;
      initializedRef.current = true;

      if (prefs.asyncClosingSoon) {
        const now = Date.now();
        const combined = [...info.live, ...info.recent];
        for (const meeting of combined) {
          if (!meeting.asyncEndsAt || meeting.asyncRevealedAt) continue;
          const remainingMs = Date.parse(meeting.asyncEndsAt) - now;
          const key = `${meeting.type}:${meeting.id}:${meeting.asyncEndsAt}`;
          if (remainingMs > 0 && remainingMs <= ASYNC_CLOSING_SOON_MS && !notifiedClosingRef.current.has(key)) {
            notifiedClosingRef.current.add(key);
            const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
            const path = `${meetingSections[meeting.type]}/${meeting.id}`;
            void notifyDesktop('asyncClosingSoon', {
              title: t('desktop.notifications.events.asyncClosingSoonTitle'),
              body: t('desktop.notifications.events.asyncClosingSoonBody', {
                name: meeting.name,
                minutes,
              }),
              path,
            });
          }
        }
      }
    };

    void poll();
    const timer = setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [active, prefs.meetingStarted, prefs.asyncClosingSoon, t]);
}

/**
 * Fires a native desktop notification when it transitions into the current
 * user's turn in a live daily stand-up. Completely inert in regular browsers.
 */
export function useYourTurnNotification({
  isMyTurn,
  meetingName,
  path,
}: {
  isMyTurn: boolean;
  meetingName: string | undefined;
  path: string;
}) {
  const { t } = useTranslation('account');
  const wasMyTurnRef = useRef(isMyTurn);

  useEffect(() => {
    const becameMyTurn = isMyTurn && !wasMyTurnRef.current;
    wasMyTurnRef.current = isMyTurn;
    if (!becameMyTurn || !meetingName || !isDesktopApp()) return;
    void notifyDesktop('yourTurn', {
      title: t('desktop.notifications.events.yourTurnTitle'),
      body: t('desktop.notifications.events.yourTurnBody', { name: meetingName }),
      path,
    });
  }, [isMyTurn, meetingName, path, t]);
}
