import {
  apiUrl,
  DEFAULT_OPENSCRUM_URL,
  explainHttpError,
  normalizeBaseUrl,
} from './client.ts';
import type {
  AfterResponseMiddleware,
  Authentication,
  BeforeRequestMiddleware,
  Bundle,
  HttpRequestOptions,
  HttpResponse,
  ZObject,
} from './types.ts';

/**
 * Attaches the OpenSCRUM personal API token (`Authorization: Bearer os_...`)
 * and JSON headers to every outgoing Zapier API request.
 */
export const addAuthHeaders: BeforeRequestMiddleware = (
  request: HttpRequestOptions,
  z: ZObject,
  bundle: Bundle,
) => {
  const token = bundle.authData?.apiToken?.trim();
  if (!token) {
    throw new z.errors.Error(
      'Personal API token is missing. Create one under Account → API tokens in OpenSCRUM.',
      'MissingToken',
      401,
    );
  }
  return {
    ...request,
    headers: {
      Accept: 'application/json',
      ...(request.body !== undefined || request.json !== undefined
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...request.headers,
      Authorization: `Bearer ${token}`,
    },
  };
};

/**
 * Translates OpenSCRUM HTTP errors into clear Zapier error messages while
 * guaranteeing the personal API token is never echoed back.
 */
export const handleHttpErrors: AfterResponseMiddleware = (
  response: HttpResponse,
  z: ZObject,
  bundle: Bundle,
) => {
  if (response.status >= 400) {
    const message = explainHttpError(response, bundle.authData?.apiToken);
    throw new z.errors.Error(message, `HTTP_${response.status}`, response.status);
  }
  return response;
};

/**
 * Verifies the personal API token and instance URL against `GET /api/planning/sessions`.
 * Works with both Read only and Read and write tokens and any organisation role.
 */
export async function testAuthentication(z: ZObject, bundle: Bundle) {
  let baseUrl: string;
  try {
    baseUrl = normalizeBaseUrl(bundle.authData?.baseUrl);
  } catch (error) {
    throw new z.errors.Error(
      error instanceof Error ? error.message : 'Invalid OpenSCRUM URL.',
      'InvalidBaseUrl',
      400,
    );
  }
  const response = await z.request<unknown[]>({
    url: apiUrl(bundle, '/api/planning/sessions'),
    method: 'GET',
  });
  return {
    ok: true,
    baseUrl,
    planningSessionsCount: Array.isArray(response.json) ? response.json.length : 0,
  };
}

export const authentication: Authentication = {
  type: 'custom',
  fields: [
    {
      key: 'baseUrl',
      label: 'OpenSCRUM Instance URL',
      type: 'string',
      required: true,
      default: DEFAULT_OPENSCRUM_URL,
      placeholder: 'https://app.open-scrum.com',
      helpText:
        'Use `https://app.open-scrum.com` for hosted OpenSCRUM, or enter your self-hosted `https://` URL.',
    },
    {
      key: 'apiToken',
      label: 'Personal API Token',
      type: 'password',
      required: true,
      placeholder: 'os_...',
      helpText:
        'Create a personal API token under **Account → API tokens** in OpenSCRUM. Read-only tokens work for searches and summaries; Read and write tokens are required for creating sessions, adding stories, and adding action items.',
    },
  ],
  test: testAuthentication,
  connectionLabel: (_z, bundle) => {
    try {
      const url = new URL(normalizeBaseUrl(bundle.authData?.baseUrl));
      return `OpenSCRUM (${url.host})`;
    } catch {
      return 'OpenSCRUM';
    }
  },
};
