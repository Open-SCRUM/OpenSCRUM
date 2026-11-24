import { errorCodeOf } from './i18n/error-codes.ts';

/**
 * Ends the request with an error response carrying this status and message,
 * and the error's code when it is one people see in the web app, which shows
 * it in their language (see i18n/error-codes.ts).
 */
export function fail(statusCode: number, message: string): never {
  const code = errorCodeOf(message);
  throw Object.assign(new Error(message), { statusCode }, code && { code });
}
