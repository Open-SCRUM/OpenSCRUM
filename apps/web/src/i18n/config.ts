import { DEFAULT_LOCALE, LOCALES, type Locale } from '@openscrum/shared';
import type { InitOptions, Resource } from 'i18next';

/** The namespace a `t()` call without one looks in: words used across the whole app. */
export const DEFAULT_NAMESPACE = 'common';

/**
 * How i18next is set up, given the messages loaded so far. The app and its
 * tests use the same options, so that what the tests check is what runs.
 * Plurals follow the language's own rules (`Intl.PluralRules`): a message with
 * a `count` is looked up under `key_one`, `key_other` and so on.
 */
export const i18nOptions = (language: Locale, resources: Resource): InitOptions => ({
  lng: language,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: [...LOCALES],
  load: 'currentOnly',
  resources,
  defaultNS: DEFAULT_NAMESPACE,
  // React escapes what it renders already.
  interpolation: { escapeValue: false },
  // The messages are all in hand, so there is nothing to wait for.
  initAsync: false,
});
