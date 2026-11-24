import i18next from 'i18next';

/**
 * What an error from the API says, for the person reading it: the message for
 * its `code` in the language being shown (src/locales/<language>/errors.json),
 * otherwise the server's own words, which are in English, otherwise a general
 * "Something went wrong." The server gives a code to the errors people commonly
 * see (apps/server/src/i18n/error-codes.ts).
 */
export function translatedError(code: unknown, message: unknown): string {
  if (typeof code === 'string' && i18next.exists(code, { ns: 'errors' })) {
    return i18next.t(code, { ns: 'errors' });
  }
  if (typeof message === 'string' && message) return message;
  return i18next.t('somethingWentWrong', { ns: 'common', defaultValue: 'Something went wrong.' });
}

// Tells the server about errors in this page, so that the operator sees them on
// the operator dashboard (see apps/server/src/errors.ts) before anyone has to
// complain. Only the message, the stack, the page's path and the browser's
// user agent are sent: never the query string or fragment, the page's content
// or anything typed into it. A render error that React does not catch reaches
// the window as an `error` event, so it is reported too.

/** The longest of each field that is sent; the server keeps no more. */
const LIMITS = { message: 1000, stack: 4096, route: 300, userAgent: 500 };

/**
 * The page's path with anything that looks like an id or a secret, such as an
 * invitation link, replaced by `:id`: a segment after the first that is not a
 * short word of lowercase letters and hyphens. The first names the page.
 */
export function routeOf(pathname: string) {
  return pathname
    .split('/')
    .map((segment, index) => (index <= 1 || /^([a-z][a-z-]{0,19})?$/.test(segment) ? segment : ':id'))
    .join('/');
}

/** The message and stack of whatever was thrown, which need not be an Error. */
function describe(thrown: unknown, fallback = '') {
  if (thrown instanceof Error) return { message: `${thrown.name}: ${thrown.message}`, stack: thrown.stack };
  if (thrown === undefined || thrown === null) return { message: fallback };
  return { message: typeof thrown === 'string' ? thrown : fallback || String(thrown) };
}

/** Starts reporting this page's uncaught errors and unhandled rejections. Each message is sent once a page load. */
export function reportErrors(target: Window = window) {
  const reported = new Set<string>();

  function report({ message, stack }: { message: string; stack?: string }) {
    if (!message || reported.has(message)) return;
    reported.add(message);
    const body = {
      message: message.slice(0, LIMITS.message),
      ...(stack && { stack: stack.slice(0, LIMITS.stack) }),
      route: routeOf(target.location.pathname).slice(0, LIMITS.route),
      userAgent: target.navigator.userAgent.slice(0, LIMITS.userAgent),
    };
    // Sent even as the page closes. A report that fails is not reported in turn.
    target
      .fetch('/api/client-errors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        keepalive: true,
      })
      .catch(() => {});
  }

  target.addEventListener('error', (event) => report(describe(event.error, event.message)));
  target.addEventListener('unhandledrejection', (event) =>
    report(describe(event.reason, 'Unhandled promise rejection')),
  );
}
