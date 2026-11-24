import { DEFAULT_LOCALE, LOCALES, type Locale } from '@openscrum/shared';
import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { db } from '../db/client.ts';
import { users } from '../db/schema.ts';
import { summaryTemplates } from './index.ts';

// Which language to write a summary in for whoever asked for it. Kept apart
// from index.ts, which needs no database, so that the templates can be used
// and tested on their own.

const isLocale = (value: unknown): value is Locale => LOCALES.some((locale) => locale === value);

/** The language we offer that best fits a tag such as "de-AT" or "en-US". */
export function matchLocale(tag: string): Locale | undefined {
  const wanted = tag.trim().toLowerCase();
  const language = wanted.split('-')[0];
  return (
    LOCALES.find((locale) => locale.toLowerCase() === wanted) ??
    LOCALES.find((locale) => locale.toLowerCase().split('-')[0] === language)
  );
}

/** The language we offer that an `Accept-Language` header prefers most, if any. */
export function acceptedLocale(header: string | undefined): Locale | undefined {
  if (!header) return undefined;
  const ranges = header
    .split(',')
    .map((part, index) => {
      const [tag = '', ...parameters] = part.split(';');
      const q = parameters.map((p) => /^\s*q\s*=\s*([\d.]+)\s*$/.exec(p)?.[1]).find(Boolean);
      return { tag: tag.trim(), q: q === undefined ? 1 : Number(q), index };
    })
    .filter(({ tag, q }) => tag && tag !== '*' && q > 0)
    // Highest first; equal weights keep the order they were sent in.
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const { tag } of ranges) {
    const match = matchLocale(tag);
    if (match) return match;
  }
  return undefined;
}

/**
 * The language to write to whoever made this request in: the one saved on
 * their account, then the one their browser asks for, then British English. A
 * request made with an API token goes by its header only, so that a script
 * reading an export gets the same words whatever language its owner chose.
 */
export async function requestLocale(request: FastifyRequest): Promise<Locale> {
  const userId = request.org && !request.org.token ? request.org.user.id : undefined;
  if (userId) {
    const [user] = await db.select({ locale: users.locale }).from(users).where(eq(users.id, userId));
    if (isLocale(user?.locale)) return user.locale;
  }
  return acceptedLocale(request.headers['accept-language']) ?? DEFAULT_LOCALE;
}

/** The summary templates for whoever made this request. */
export const requestTemplates = async (request: FastifyRequest) =>
  summaryTemplates(await requestLocale(request));
