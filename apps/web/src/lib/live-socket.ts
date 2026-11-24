import { useEffect, useRef, useState } from 'react';

const FIRST_RETRY_MS = 1000;
const LONGEST_RETRY_MS = 30_000;

/** How long to wait before the given retry (counting from 0): doubling, capped, with jitter. */
export function retryDelay(attempt: number) {
  const ceiling = Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** attempt);
  // Anywhere from half to all of the ceiling, so that after a server restart
  // the tabs do not all come back in the same second.
  return ceiling * (0.5 + Math.random() / 2);
}

/** The close code of a server that is restarting (see closeAllSockets on the server). */
export const RESTART_CLOSE_CODE = 1012;
const RESTART_DELAY_MIN_MS = 100;
const RESTART_DELAY_MAX_MS = 800;

/**
 * How long to wait before reconnecting after a close with `code`. A server
 * that is restarting says so, and another is ready (or about to be), so the
 * tab comes back within a second, at a random moment so that they do not all
 * arrive at once. Anything else may be an outage, so it backs off.
 */
export function reconnectDelay(code: number, attempt: number, random = Math.random) {
  if (code === RESTART_CLOSE_CODE) {
    return RESTART_DELAY_MIN_MS + random() * (RESTART_DELAY_MAX_MS - RESTART_DELAY_MIN_MS);
  }
  return retryDelay(attempt);
}

/**
 * Keeps a live view of a meeting open over a WebSocket and gives back its
 * latest state. `state` is undefined while loading and null if the meeting
 * cannot be opened; `connected` is false while the connection is down.
 *
 * When the connection drops, `checkPath` is fetched to find out whether the
 * server closed it because the meeting is gone or may not be seen (404 or
 * 401), and if not it reconnects with a growing, jittered delay. After a
 * server restart (close code 1012) it skips the check and reconnects within a
 * second. It also reconnects at once when the network returns or a hidden tab
 * is shown again.
 * `onClose` may return true to stop reconnecting, for a close the page
 * handles itself.
 */
export function useLiveSocket<State>(
  socketPath: string,
  checkPath: string,
  onClose?: (event: CloseEvent) => boolean,
) {
  const [state, setState] = useState<State | null>();
  const [connected, setConnected] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let stopped = false;

    const connect = () => {
      clearTimeout(retry);
      retry = undefined;
      if (socket && socket.readyState <= WebSocket.OPEN) return;
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
      const current = new WebSocket(`${protocol}://${location.host}${socketPath}`);
      socket = current;
      current.onopen = () => {
        attempt = 0;
        setConnected(true);
      };
      current.onmessage = (event) => setState(JSON.parse(event.data) as State);
      current.onclose = async (event) => {
        if (stopped || socket !== current) return;
        socket = undefined;
        if (onCloseRef.current?.(event)) return;
        setConnected(false);
        if (event.code === RESTART_CLOSE_CODE) {
          retry = setTimeout(connect, reconnectDelay(event.code, attempt));
          return;
        }
        // The server drops the connection when the meeting does not exist or
        // may not be seen, so find out which before trying again.
        const response = await fetch(checkPath).catch(() => undefined);
        if (stopped) return;
        if (response?.status === 404 || response?.status === 401) setState(null);
        else retry = setTimeout(connect, reconnectDelay(event.code, attempt++));
      };
    };

    // Do not wait out the delay when there is a reason to think it will work now.
    const reconnectNow = () => {
      if (!stopped && !socket) {
        attempt = 0;
        connect();
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') reconnectNow();
    };

    connect();
    window.addEventListener('online', reconnectNow);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      stopped = true;
      clearTimeout(retry);
      window.removeEventListener('online', reconnectNow);
      document.removeEventListener('visibilitychange', onVisible);
      socket?.close();
    };
  }, [socketPath, checkPath]);

  return { state, connected };
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea, select';

/**
 * Keeps keyboard focus from being lost when someone else's change removes the
 * list item that has it (a card or story deleted by another person). Focus
 * then moves to whatever took its place in the list, or to the page's main
 * area if the list is gone. Call it with the meeting's state.
 */
export function useKeepFocus(state: unknown) {
  const last = useRef<{ item: Element; list: Element; index: number } | null>(null);

  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      const item = event.target instanceof Element ? event.target.closest('li') : null;
      const list = item?.parentElement;
      last.current = item && list ? { item, list, index: [...list.children].indexOf(item) } : null;
    };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, []);

  useEffect(() => {
    const lost = last.current;
    if (!lost || lost.item.isConnected) return;
    last.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const list = lost.list.isConnected ? lost.list : null;
    const neighbour = list?.children[Math.min(lost.index, list.children.length - 1)];
    const target = neighbour?.querySelector<HTMLElement>(FOCUSABLE);
    if (target) return target.focus();
    const main = document.querySelector<HTMLElement>('main');
    main?.setAttribute('tabindex', '-1');
    main?.focus();
  }, [state]);
}

/**
 * The text to put in a polite live region (for example `<p role="status"
 * className="sr-only">`) when someone else changes the story being worked
 * on, such as "Now estimating: Login page". It is empty on first load and for
 * the person's own changes. Adding or importing a story can move the meeting
 * to it, from several places, so anything the person clicked, typed or
 * submitted in the last 15 seconds counts as their own.
 */
export function useStoryAnnouncement(
  loaded: boolean,
  storyId: string | null | undefined,
  title: string | undefined,
  label: string,
) {
  const [message, setMessage] = useState('');
  const ownAction = useRef(0);
  useEffect(() => {
    const mark = () => {
      ownAction.current = Date.now();
    };
    const events = ['pointerdown', 'keydown', 'submit'] as const;
    for (const event of events) document.addEventListener(event, mark, true);
    return () => {
      for (const event of events) document.removeEventListener(event, mark, true);
    };
  }, []);
  const previous = useRef<string | null | undefined>(undefined);
  const latestTitle = useRef(title);
  latestTitle.current = title;

  useEffect(() => {
    if (!loaded) return;
    const before = previous.current;
    previous.current = storyId ?? null;
    if (before === undefined || before === (storyId ?? null)) return;
    const mine = Date.now() - ownAction.current < 15_000;
    setMessage(storyId && !mine ? `${label}: ${latestTitle.current}` : '');
  }, [loaded, storyId, label]);

  return message;
}
