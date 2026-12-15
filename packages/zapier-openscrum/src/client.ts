import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Bundle, HttpResponse, ZObject } from './types.ts';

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

export interface StoryInput {
  title: string;
  description?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

export function requireUuid(value: string | undefined, label: string, z: ZObject): string {
  const trimmed = (value ?? '').trim();
  if (!isUuid(trimmed)) {
    throw new z.errors.Error(`${label} must be a valid OpenSCRUM UUID.`, 'InvalidInput', 400);
  }
  return trimmed;
}

export function validateIsoDate(value: string, label: string, z: ZObject): string {
  const trimmed = value.trim();
  if (!ISO_DATE_RE.test(trimmed)) {
    throw new z.errors.Error(`${label} must be a date in YYYY-MM-DD format.`, 'InvalidInput', 400);
  }
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new z.errors.Error(`${label} is not a valid calendar date.`, 'InvalidInput', 400);
  }
  return trimmed;
}

/**
 * Validates and normalises the OpenSCRUM instance URL.
 * Defaults to `https://app.open-scrum.com` and accepts any self-hosted `https://`
 * URL (plus `http://localhost` / `http://127.0.0.1` for local development/tests).
 */
export function normalizeBaseUrl(rawUrl?: string): string {
  const text = (rawUrl?.trim() || DEFAULT_OPENSCRUM_URL).replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error(`OpenSCRUM URL is not a valid web address: ${text}`);
  }
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error('OpenSCRUM URL must start with https:// (http:// is only allowed for localhost).');
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

export function apiUrl(bundle: Pick<Bundle<unknown>, 'authData'>, path: string): string {
  const base = normalizeBaseUrl(bundle.authData?.baseUrl);
  return `${base}${path}`;
}

export function redactToken(text: string, token?: string): string {
  const trimmed = token?.trim();
  return trimmed ? text.replaceAll(trimmed, '[token]') : text;
}

export function explainHttpError(response: HttpResponse, token?: string): string {
  const json = response.json as { message?: unknown; error?: unknown } | null | undefined;
  const detail =
    typeof json?.message === 'string'
      ? json.message
      : typeof json?.error === 'string'
        ? json.error
        : null;

  let message: string;
  switch (response.status) {
    case 401:
      message =
        'OpenSCRUM rejected the personal API token (wrong, expired, or revoked). Create a new token under Account → API tokens.';
      break;
    case 403:
      message = detail ?? 'You do not have permission for this action, or the token is read-only.';
      break;
    case 404:
      message = detail ?? 'Resource not found in this token’s organisation.';
      break;
    case 429:
      message = 'OpenSCRUM rate limit reached (600 requests per minute per token). Wait a minute and try again.';
      break;
    default:
      message = detail ?? `OpenSCRUM answered with HTTP ${response.status}.`;
      break;
  }
  return redactToken(message, token);
}

export function parseStoriesInput(input: unknown, z: ZObject): StoryInput[] {
  if (Array.isArray(input)) {
    return normalizeStoryArray(input, z);
  }
  if (typeof input !== 'string') return [];
  const trimmed = input.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new z.errors.Error(
        'Stories JSON is not valid JSON. Provide one title per line or a JSON array.',
        'InvalidInput',
        400,
      );
    }
    if (!Array.isArray(parsed)) {
      throw new z.errors.Error(
        'Stories JSON must be an array of titles or { "title", "description" } objects.',
        'InvalidInput',
        400,
      );
    }
    return normalizeStoryArray(parsed, z);
  }

  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((title) => ({ title }));
}

function normalizeStoryArray(items: unknown[], z: ZObject): StoryInput[] {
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
        throw new z.errors.Error('Every story object must include a non-empty "title" string.', 'InvalidInput', 400);
      }
      const description =
        typeof record.description === 'string' && record.description.trim().length > 0
          ? record.description.trim()
          : undefined;
      result.push(description ? { title, description } : { title });
      continue;
    }
    throw new z.errors.Error(
      'Each story must be a string title or an object with "title" and optional "description".',
      'InvalidInput',
      400,
    );
  }
  return result;
}

export function parseCardsInput(input: unknown, z: ZObject): string[] | undefined {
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
      throw new z.errors.Error('Cards must be comma-separated values or a JSON array of strings.', 'InvalidInput', 400);
    }
    if (!Array.isArray(parsed)) {
      throw new z.errors.Error('Cards JSON must be an array of strings.', 'InvalidInput', 400);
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

/**
 * Adds stories to a planning session via OpenSCRUM's REST API:
 * - uses `POST /api/planning/sessions/:id/stories/bulk` for plain titles
 * - uses sequential `POST /api/planning/sessions/:id/stories` when descriptions are present
 */
export async function addPlanningStories(
  z: ZObject,
  bundle: Pick<Bundle<unknown>, 'authData'>,
  sessionId: string,
  stories: StoryInput[],
): Promise<{ sessionId: string; storiesAdded: number }> {
  const id = requireUuid(sessionId, 'Planning session ID', z);
  if (stories.length === 0) {
    throw new z.errors.Error('Provide at least one story title to add.', 'InvalidInput', 400);
  }
  if (stories.length > MAX_STORIES_PER_CALL) {
    throw new z.errors.Error(`Add at most ${MAX_STORIES_PER_CALL} stories at a time.`, 'InvalidInput', 400);
  }

  const hasDescriptions = stories.some((story) => Boolean(story.description));
  if (!hasDescriptions) {
    await z.request({
      url: apiUrl(bundle, `/api/planning/sessions/${id}/stories/bulk`),
      method: 'POST',
      body: { titles: stories.map((story) => story.title) },
    });
    return { sessionId: id, storiesAdded: stories.length };
  }

  let added = 0;
  for (const story of stories) {
    try {
      await z.request({
        url: apiUrl(bundle, `/api/planning/sessions/${id}/stories`),
        method: 'POST',
        body: {
          title: story.title,
          ...(story.description ? { description: story.description } : {}),
        },
      });
    } catch (error) {
      if (added === 0) throw error;
      const detail = error instanceof Error ? error.message : 'Request failed.';
      throw new z.errors.Error(`Added ${added} of ${stories.length} stories, then failed: ${detail}`);
    }
    added += 1;
  }
  return { sessionId: id, storiesAdded: added };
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
 * comparison and replay-window checking.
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

export function getHeaderValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  ...names: string[]
): string | undefined {
  if (!headers) return undefined;
  const targets = names.map((name) => name.toLowerCase());
  for (const target of targets) {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() !== target || value === undefined) continue;
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return undefined;
}
