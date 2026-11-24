import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { DEFAULT_LOCALE } from '@openscrum/shared';

// Dates, times and numbers the way the chosen language writes them. Pages use
// these instead of `toLocaleDateString` and the like, which follow the
// browser's language rather than the one chosen in OpenSCRUM.

type When = Date | number | string;

const SECOND = 1000;
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600 * SECOND],
  ['month', 30 * 24 * 3600 * SECOND],
  ['week', 7 * 24 * 3600 * SECOND],
  ['day', 24 * 3600 * SECOND],
  ['hour', 3600 * SECOND],
  ['minute', 60 * SECOND],
];

/** The formatting helpers for one language. */
export function createFormat(locale: string) {
  const asDate = (value: When) => (value instanceof Date ? value : new Date(value));
  return {
    /** A date, such as "23 Nov 2026". Pass options for another style. */
    date: (value: When, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }) =>
      new Intl.DateTimeFormat(locale, options).format(asDate(value)),
    /** A time of day, such as "16:30". */
    time: (value: When, options: Intl.DateTimeFormatOptions = { timeStyle: 'short' }) =>
      new Intl.DateTimeFormat(locale, options).format(asDate(value)),
    /** A date and the time of day, such as "23 Nov 2026, 16:30". */
    dateTime: (
      value: When,
      options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
    ) => new Intl.DateTimeFormat(locale, options).format(asDate(value)),
    /** How long ago, or how long until: "2 hours ago", "tomorrow". `now` is for tests. */
    relativeTime: (value: When, now: When = new Date()) => {
      const difference = asDate(value).getTime() - asDate(now).getTime();
      const [unit, size] =
        UNITS.find(([, size]) => Math.abs(difference) >= size) ?? (['second', SECOND] as const);
      return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(
        Math.round(difference / size),
        unit,
      );
    },
    /** A number with the language's separators: "1,234.5" or "1.234,5". */
    number: (value: number, options?: Intl.NumberFormatOptions) =>
      new Intl.NumberFormat(locale, options).format(value),
  };
}

export type Format = ReturnType<typeof createFormat>;

/** The formatting helpers for the language the person is using; they change with it. */
export function useFormat(): Format {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? DEFAULT_LOCALE;
  return useMemo(() => createFormat(locale), [locale]);
}
