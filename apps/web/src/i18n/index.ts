import type { Locale } from '@openscrum/shared';
import i18next, { type Resource } from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import { i18nOptions } from './config.ts';
import { chooseLocale, isLocale } from './locale.ts';

export { useFormat } from './format.ts';
export { isLocale, localeNames, localesToReview } from './locale.ts';

// The messages live in src/locales/<language>/<namespace>.json. British
// English is part of the app itself; the other languages are fetched when
// someone uses them. A new namespace is just a new file: nothing here lists them.
const bundled = import.meta.glob('../locales/en-GB/*.json', { eager: true, import: 'default' });
const others = import.meta.glob(['../locales/*/*.json', '!../locales/en-GB/*.json'], {
  import: 'default',
});

const STORAGE_KEY = 'locale';

/** The namespace and language a message file is for, from its path. */
const describe = (path: string) => {
  const [, language = '', namespace = ''] = /locales\/([^/]+)\/([^/]+)\.json$/.exec(path) ?? [];
  return { language, namespace };
};

const remembered = () => {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable (for example in a private window): start from the browser's language.
    return null;
  }
};

const remember = (locale: Locale) => {
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // Not remembered; nothing else to do.
  }
};

const loaded = new Set<string>(['en-GB']);

/** Fetches a language's messages, once, and hands them to i18next. */
async function load(locale: Locale) {
  if (loaded.has(locale)) return;
  await Promise.all(
    Object.entries(others)
      .filter(([path]) => describe(path).language === locale)
      .map(async ([path, messages]) => {
        i18next.addResourceBundle(locale, describe(path).namespace, await messages(), true, true);
      }),
  );
  loaded.add(locale);
}

const show = async (locale: Locale) => {
  await load(locale);
  await i18next.changeLanguage(locale);
};

/**
 * Switches the language, with no reload: every page that uses `useTranslation`
 * or `useFormat` redraws in it. It is remembered in this browser so that the
 * next visit starts in it; saving it on the person's account is up to the caller.
 */
export async function setLocale(locale: Locale) {
  await show(locale);
  remember(locale);
}

/** The language being shown. */
export const currentLocale = (): Locale =>
  isLocale(i18next.resolvedLanguage) ? i18next.resolvedLanguage : 'en-GB';

/** The language being shown, and a way to change it. */
export function useLocale() {
  const { i18n } = useTranslation();
  return { locale: isLocale(i18n.resolvedLanguage) ? i18n.resolvedLanguage : 'en-GB', setLocale };
}

/**
 * Starts translation, in the language this person chose last time or else the
 * browser's. Resolves once its messages are in, so the first thing drawn is
 * already in the right language.
 */
export async function initI18n() {
  const resources: Resource = {};
  for (const [path, messages] of Object.entries(bundled)) {
    const { language, namespace } = describe(path);
    (resources[language] ??= {})[namespace] = messages as Record<string, unknown>;
  }
  // Starts in British English, whose messages are in hand, then moves on to the chosen language.
  await i18next.use(initReactI18next).init(i18nOptions('en-GB', resources));
  // Keeps the page's own language, which screen readers and hyphenation use, in step.
  const showLanguage = (language: string) => {
    document.documentElement.lang = language;
  };
  i18next.on('languageChanged', showLanguage);
  // Not remembered: until someone chooses a language, the browser's is followed.
  await show(chooseLocale(navigator.languages, remembered()));
  showLanguage(i18next.language);
}
