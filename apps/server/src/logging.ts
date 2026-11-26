// The server's logger, which keeps secrets out of what it writes: links that let
// their holder in, codes and tokens in addresses, and the credentials that
// errors from other services' libraries carry.
import type { FastifyLoggerOptions, FastifyRequest, FastifyServerOptions } from 'fastify';

type LoggerOptions = Exclude<FastifyServerOptions['logger'], boolean | undefined>;

const CENSOR = '[redacted]';

/** Query parameters that are secrets, wherever they appear. */
const SECRET_PARAMS = new Set([
  'code',
  'state',
  'token',
  'pending',
  'invitationid',
  'access_token',
  'refresh_token',
  'id_token',
  'client_secret',
  'code_verifier',
  'secret',
]);

/**
 * The part of a path that follows one of these is a secret: guest links (the
 * page and the API), invitations (the id is what grants access) and the link
 * in a password reset email.
 */
const SECRET_PATH = /(\/(?:api\/guest\/links|join|invitations|api\/auth\/reset-password)\/)[^/?#\s"']+/gi;

/** Better Auth takes the invitation as `id` here, which elsewhere is no secret. */
const INVITATION_QUERY = /(\/organization\/get-invitation\?(?:[^\s"']*&)?id=)[^&#\s"']+/gi;

/** A parameter of a query string, or of a form-encoded body. */
const PARAM = /(^|[?&])([^=&?#\s"']+)=([^&#\s"']*)/g;

const decode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** Takes the secrets out of an address, or out of a message or stack that quotes one. */
export function scrubText(text: string): string {
  return (
    text
      .replace(SECRET_PATH, `$1${CENSOR}`)
      .replace(INVITATION_QUERY, `$1${CENSOR}`)
      .replace(PARAM, (match, before: string, name: string, value: string) => {
        if (SECRET_PARAMS.has(decode(name).toLowerCase())) return `${before}${name}=${CENSOR}`;
        // An address handed on in another, such as `callbackURL` or `redirect`.
        const inner = decode(value);
        return inner !== value && scrubText(inner) !== inner ? `${before}${name}=${CENSOR}` : match;
      })
      .replace(/\b(Bearer|Basic) +[\w.~+/=-]{16,}/gi, `$1 ${CENSOR}`)
      // Drizzle lists a failed query's values in the error's message.
      .replace(/(\nparams: )[\s\S]*?(?=\n\s+at |$)/g, `$1${CENSOR}`)
  );
}

/** Names of properties whose values are never logged. */
const SECRET_KEY =
  /authorization$|cookie$|tokens?$|secret$|password$|api[-_]?key$|code[-_]?verifier$|^guestLink$|^(params|parameters|args)$/i;

/**
 * A copy of an error, or of anything it holds, without the secrets. The
 * libraries that call other services put the request they made on the error,
 * headers and all, at no one fixed place. The original is left as it was.
 */
function scrub(value: unknown, key = '', ancestors = new Set<object>()): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (typeof value !== 'object' || value === null) return value;
  if (ArrayBuffer.isView(value)) return '[binary]';
  if (ancestors.has(value) || ancestors.size >= 8) return '[nested]';
  const isError = value instanceof Error;
  if (!isError && 'toJSON' in value && typeof value.toJSON === 'function') {
    return scrub(value.toJSON(), key, ancestors);
  }

  ancestors.add(value);
  let copy: unknown;
  if (Array.isArray(value)) {
    copy = value.map((entry) => scrub(entry, key, ancestors));
  } else {
    const source = value as Record<string, unknown>;
    const names = new Set<string>();
    // An error's own message, stack and cause are not found by looking through it.
    if (isError) {
      for (const name of ['message', 'stack', 'cause', 'errors']) {
        if (source[name] !== undefined) names.add(name);
      }
    }
    for (const name in source) names.add(name);
    // What was sent with a request holds codes and tokens under any name.
    const sent = /^(config|request)$/i.test(key);
    copy = {
      ...(isError && { type: value.constructor.name }),
      ...Object.fromEntries(
        [...names].map((name) => [
          name,
          SECRET_KEY.test(name) || (sent && (name === 'data' || name === 'body'))
            ? CENSOR
            : scrub(source[name], name, ancestors),
        ]),
      ),
    };
  }
  ancestors.delete(value);
  return copy;
}

/**
 * What `Fastify({ logger })` is given. `stream` is where the lines go instead
 * of standard output.
 */
export function loggerOptions(stream?: FastifyLoggerOptions['stream']): LoggerOptions {
  return {
    ...(stream && { stream }),
    serializers: {
      // Fastify's own, with the secrets taken out of the address.
      req: (request: FastifyRequest) => ({
        method: request.method,
        url: request.url && scrubText(request.url),
        version: request.headers?.['accept-version'] as string | undefined,
        host: request.host,
        remoteAddress: request.ip,
        remotePort: request.socket?.remotePort,
      }),
      err: (error) => scrub(error) as { type: string; message: string; stack: string },
    },
    // For headers and tokens logged some other way than through those two.
    redact: {
      censor: CENSOR,
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'headers.authorization',
        'headers.cookie',
        'err.config.headers.Authorization',
        'err.config.headers.authorization',
        'err.response.config.headers.*',
        'token',
        'accessToken',
        'refreshToken',
        '*.token',
        '*.accessToken',
        '*.refreshToken',
        '*.access_token',
        '*.refresh_token',
      ],
    },
    hooks: {
      // Fastify quotes addresses in some of its messages, such as the one for a
      // route that is not there, and messages pass by the serializers.
      logMethod(args, method) {
        const [first] = args as unknown[];
        const error = first instanceof Error ? first : (first as { err?: unknown } | null)?.err;
        // Given no message, pino would take the error's own, untouched.
        const all: unknown[] =
          args.length === 1 && error instanceof Error ? [first, error.message] : args;
        method.apply(
          this,
          all.map((arg) => (typeof arg === 'string' ? scrubText(arg) : arg)) as Parameters<
            typeof method
          >,
        );
      },
    },
  };
}
