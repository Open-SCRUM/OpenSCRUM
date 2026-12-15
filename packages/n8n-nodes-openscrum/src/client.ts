import { createHmac, timingSafeEqual } from 'node:crypto';

export const DEFAULT_OPENSCRUM_URL = 'https://app.open-scrum.com';
export const MAX_STORIES_PER_CALL = 100;

export const OPENSCRUM_WEBHOOK_EVENTS = [
  'meeting.created',
  'meeting.archived',
  'meeting.revealed',
  'estimate.agreed',
  'action_item.created',
  'refinement.outcome_recorded',
] as const;

export type OpenScrumWebhookEvent = (typeof OPENSCRUM_WEBHOOK_EVENTS)[number];

export interface OpenScrumCredentials {
  baseUrl?: string;
  apiToken?: string;
}

export interface StoryInput {
  title: string;
  description?: string;
}

export interface WebhookEnvelope {
  id: string;
  event: string;
  createdAt: string;
  organizationId?: string;
  data: Record<string, unknown>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Error whose message is safe to show to workflow users (never contains the API token). */
export class OpenScrumError extends Error {
  readonly statusCode: number | undefined;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'OpenScrumError';
    this.statusCode = statusCode;
  }
}

export function isUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

export function requireUuid(value: string, label: string): string {
  const trimmed = value.trim();
  if (!isUuid(trimmed)) {
    throw new OpenScrumError(`${label} must be a valid OpenSCRUM UUID.`);
  }
  return trimmed;
}

export function validateIsoDate(value: string, label: string): string {
  const trimmed = value.trim();
  if (!ISO_DATE_RE.test(trimmed)) {
    throw new OpenScrumError(`${label} must be a date in YYYY-MM-DD format.`);
  }
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new OpenScrumError(`${label} is not a valid calendar date.`);
  }
  return trimmed;
}

/**
 * Validates and normalises the OpenSCRUM instance URL.
 * Defaults to `https://app.open-scrum.com` and accepts any self-hosted `https://`
 * URL (plus `http://localhost` / `http://127.0.0.1` for local development).
 */
export function normalizeBaseUrl(rawUrl?: string): string {
  const text = (rawUrl?.trim() || DEFAULT_OPENSCRUM_URL).replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new OpenScrumError(`OpenSCRUM URL is not a valid web address: ${text}`);
  }
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new OpenScrumError('OpenSCRUM URL must start with https:// (http:// is only allowed for localhost).');
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

/**
 * Parses a story list entered either as newline-separated titles, a JSON array
 * of strings, or a JSON array of `{ title, description? }` objects.
 */
export function parseStoriesInput(input: unknown): StoryInput[] {
  if (Array.isArray(input)) {
    return normalizeStoryArray(input);
  }
  if (typeof input !== 'string') return [];
  const trimmed = input.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new OpenScrumError('Stories JSON is not valid JSON. Pass a JSON array or one story title per line.');
    }
    if (!Array.isArray(parsed)) {
      throw new OpenScrumError('Stories JSON must be an array of titles or { "title", "description" } objects.');
    }
    return normalizeStoryArray(parsed);
  }

  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((title) => ({ title }));
}

function normalizeStoryArray(items: unknown[]): StoryInput[] {
  const result: StoryInput[] = [];
  for (const item of items) {
    if (typeof item === 'string') {
      const title = item.trim();
      if (title) result.push({ title });
      continue;
    }
    if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      const title = typeof record.title === 'string' ? record.title.trim() : '';
      if (!title) {
        throw new OpenScrumError('Every story object must include a non-empty "title" string.');
      }
      const description =
        typeof record.description === 'string' && record.description.trim().length > 0
          ? record.description.trim()
          : undefined;
      result.push(description ? { title, description } : { title });
      continue;
    }
    throw new OpenScrumError('Each story must be a string title or an object with "title" and optional "description".');
  }
  return result;
}

/** Parses comma-separated or JSON array card values (e.g. `1, 2, 3, 5, 8`). */
export function parseCardsInput(input: unknown): string[] | undefined {
  if (Array.isArray(input)) {
    const cards = input.map((card) => String(card).trim()).filter(Boolean);
    return cards.length > 0 ? cards : undefined;
  }
  if (typeof input !== 'string') return undefined;
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new OpenScrumError('Cards must be comma-separated values or a JSON array of strings.');
    }
    if (!Array.isArray(parsed)) {
      throw new OpenScrumError('Cards JSON must be an array of strings.');
    }
    const cards = parsed.map((card) => String(card).trim()).filter(Boolean);
    return cards.length > 0 ? cards : undefined;
  }
  const cards = trimmed
    .split(',')
    .map((card) => card.trim())
    .filter(Boolean);
  return cards.length > 0 ? cards : undefined;
}

/** Produces an OpenSCRUM `OpenSCRUM-Signature` header value (`t=<unix>,v1=<hex>`). */
export function signOpenScrumPayload(
  secret: string,
  rawBody: string | Buffer,
  timestampSeconds = Math.floor(Date.now() / 1000),
): string {
  const payload = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const digest = createHmac('sha256', secret).update(`${timestampSeconds}.${payload}`).digest('hex');
  return `t=${timestampSeconds},v1=${digest}`;
}

export interface SignatureVerificationResult {
  valid: boolean;
  reason?: string;
  timestamp?: number;
}

/**
 * Verifies OpenSCRUM's HMAC-SHA-256 webhook signature header
 * (`t=<unix seconds>,v1=<hex digest>` over `${t}.${rawBody}`) using constant-time
 * comparison and optional replay-window tolerance.
 */
export function verifyOpenScrumSignature(
  secret: string,
  signatureHeader: string | undefined,
  rawBody: string | Buffer,
  options: { toleranceSeconds?: number; nowMs?: number } = {},
): SignatureVerificationResult {
  const trimmedSecret = secret.trim();
  if (!trimmedSecret) {
    return { valid: false, reason: 'Webhook signing secret is empty.' };
  }
  if (!signatureHeader || typeof signatureHeader !== 'string') {
    return { valid: false, reason: 'Missing OpenSCRUM-Signature header.' };
  }

  let timestampRaw: string | undefined;
  let signatureHex: string | undefined;
  for (const part of signatureHeader.split(',')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (key === 't') timestampRaw = value;
    if (key === 'v1') signatureHex = value;
  }

  const timestamp = Number(timestampRaw);
  if (!timestampRaw || !Number.isInteger(timestamp) || timestamp <= 0) {
    return { valid: false, reason: 'Malformed timestamp in OpenSCRUM-Signature header.' };
  }
  if (!signatureHex || !/^[0-9a-f]{64}$/i.test(signatureHex)) {
    return { valid: false, reason: 'Malformed v1 digest in OpenSCRUM-Signature header.' };
  }

  const toleranceSeconds = options.toleranceSeconds ?? 300;
  if (toleranceSeconds > 0) {
    const nowSeconds = (options.nowMs ?? Date.now()) / 1000;
    if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
      return {
        valid: false,
        reason: `Webhook signature timestamp is outside the ${toleranceSeconds}s tolerance window.`,
        timestamp,
      };
    }
  }

  const payload = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const expected = createHmac('sha256', trimmedSecret).update(`${timestamp}.${payload}`).digest();
  const received = Buffer.from(signatureHex, 'hex');
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return { valid: false, reason: 'Invalid OpenSCRUM webhook signature.', timestamp };
  }
  return { valid: true, timestamp };
}

/** Reads a header case-insensitively from an Express/Node headers object. */
export function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  ...names: string[]
): string | undefined {
  const targets = names.map((name) => name.toLowerCase());
  for (const target of targets) {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() !== target || value === undefined) continue;
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return undefined;
}

/** Small REST client for OpenSCRUM using a personal API token (`Authorization: Bearer os_...`). */
export class OpenScrumClient {
  readonly baseUrl: string;
  readonly #token: string;
  readonly #fetchFn: typeof fetch;

  constructor(credentials: OpenScrumCredentials, fetchFn: typeof fetch = fetch) {
    this.baseUrl = normalizeBaseUrl(credentials.baseUrl);
    const token = credentials.apiToken?.trim() ?? '';
    if (!token) {
      throw new OpenScrumError(
        'Personal API token is missing. Create one under Account → API tokens in OpenSCRUM.',
      );
    }
    this.#token = token;
    this.#fetchFn = fetchFn;
  }

  async request<T = unknown>(method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
    let response: Response;
    try {
      response = await this.#fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.#token}`,
          accept: 'application/json',
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
    } catch {
      throw new OpenScrumError(`Could not reach OpenSCRUM at ${this.baseUrl}. Check the URL and network.`);
    }

    if (!response.ok) {
      const message = (await explainError(response)).replaceAll(this.#token, '[token]');
      throw new OpenScrumError(message, response.status);
    }

    const text = await response.text();
    return (text ? JSON.parse(text) : null) as T;
  }

  get<T = unknown>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }

  post<T = unknown>(path: string, body?: object): Promise<T> {
    return this.request<T>('POST', path, body);
  }

  /**
   * Adds stories to a planning session. Uses `/stories/bulk` when all stories
   * are title-only, or posts sequentially to `/stories` when descriptions are
   * provided so order is preserved and partial progress is reported on failure.
   */
  async addStories(sessionId: string, stories: StoryInput[]): Promise<{ sessionId: string; storiesAdded: number }> {
    const id = requireUuid(sessionId, 'Planning session ID');
    if (stories.length === 0) {
      throw new OpenScrumError('Provide at least one story title to add.');
    }
    if (stories.length > MAX_STORIES_PER_CALL) {
      throw new OpenScrumError(`Add at most ${MAX_STORIES_PER_CALL} stories at a time.`);
    }

    const hasDescriptions = stories.some((story) => Boolean(story.description));
    if (!hasDescriptions) {
      await this.post(`/api/planning/sessions/${id}/stories/bulk`, {
        titles: stories.map((story) => story.title),
      });
      return { sessionId: id, storiesAdded: stories.length };
    }

    let added = 0;
    for (const story of stories) {
      try {
        await this.post(`/api/planning/sessions/${id}/stories`, {
          title: story.title,
          ...(story.description ? { description: story.description } : {}),
        });
      } catch (error) {
        if (added === 0 || !(error instanceof OpenScrumError)) throw error;
        throw new OpenScrumError(
          `Added ${added} of ${stories.length} stories, then failed: ${error.message}`,
          error.statusCode,
        );
      }
      added += 1;
    }
    return { sessionId: id, storiesAdded: added };
  }
}

async function explainError(response: Response): Promise<string> {
  const parsed = (await response.json().catch(() => null)) as { message?: unknown; error?: unknown } | null;
  const detail =
    typeof parsed?.message === 'string'
      ? parsed.message
      : typeof parsed?.error === 'string'
        ? parsed.error
        : null;

  switch (response.status) {
    case 401:
      return 'OpenSCRUM rejected the personal API token (wrong, expired, or revoked). Create a new token under Account → API tokens.';
    case 403:
      return detail ?? 'You do not have permission for this action, or the token is read-only.';
    case 404:
      return detail ?? 'Resource not found in this token’s organisation.';
    case 429:
      return 'OpenSCRUM rate limit reached (600 requests per minute per token). Wait a minute and try again.';
    default:
      return detail ?? `OpenSCRUM answered with HTTP ${response.status}.`;
  }
}
