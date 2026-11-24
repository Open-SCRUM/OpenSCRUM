import { DEFAULT_LOCALE, LOCALES, type Locale } from '@openscrum/shared';

// Which language to show. Nothing here needs the browser or the build tool, so
// that it can be tested on its own.

/** What each language is called in the picker: in its own words, so that anyone can find theirs. */
export const localeNames: Record<Locale, string> = {
  'en-GB': 'English (UK)',
  de: 'Deutsch',
};

/** Languages whose translation is a first draft that a native speaker has yet to review. */
export const localesToReview: readonly Locale[] = ['de'];

export const isLocale = (value: unknown): value is Locale => LOCALES.some((locale) => locale === value);

/** The language we offer that best fits a tag from the browser, such as "de-AT" or "en-US". */
export function matchLocale(tag: string): Locale | undefined {
  const wanted = tag.toLowerCase();
  const language = wanted.split('-')[0];
  return (
    LOCALES.find((locale) => locale.toLowerCase() === wanted) ??
    LOCALES.find((locale) => locale.toLowerCase().split('-')[0] === language)
  );
}

/**
 * The language to start in: the one this person chose, if any, otherwise the
 * first of the browser's languages that we offer, otherwise British English.
 */
export function chooseLocale(browserLanguages: readonly string[], chosen?: string | null): Locale {
  if (isLocale(chosen)) return chosen;
  for (const tag of browserLanguages) {
    const match = matchLocale(tag);
    if (match) return match;
  }
  return DEFAULT_LOCALE;
}
