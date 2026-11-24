import i18next from 'i18next';
import { translatedError } from './errors.ts';

/**
 * Calls the OpenSCRUM API. Resolves with the response body, or rejects with an
 * Error carrying the server's message, in the language being shown when the
 * error has a code (see `translatedError`), and the HTTP status. It asks for
 * the language being shown, which is what the server writes summaries in for
 * someone who has not saved one on their account.
 */
export async function api<Result = void>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: object,
): Promise<Result> {
  const response = await fetch(path, {
    method,
    headers: {
      'Accept-Language': i18next.resolvedLanguage ?? 'en-GB',
      ...(body && { 'Content-Type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Object.assign(new Error(translatedError(data.code, data.message ?? data.error)), {
      status: response.status,
    });
  }
  return (response.status === 204 ? undefined : await response.json()) as Result;
}

/** Turns an API call into what a `Form` action returns: an error message, or nothing. */
export const errorMessage = (request: Promise<unknown>) =>
  request.then(
    () => undefined,
    (error: Error) => error.message,
  );
