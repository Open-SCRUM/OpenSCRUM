import { useTranslation } from 'react-i18next';
import { useFormat } from '../../i18n/index.ts';

/**
 * Numbers and dates for the capacity pages, the way the chosen language writes
 * them. A number has up to one decimal place and no thousands separator, as
 * these figures always have been.
 */
export function useCapacityFormat() {
  const format = useFormat();
  const { t } = useTranslation('capacity');
  /** A number for people: up to one decimal place, and none if it is whole. */
  const num = (value: number) =>
    format.number(Math.round(value * 10) / 10, { maximumFractionDigits: 1, useGrouping: false });
  /** A number of points with its unit: "1 point", "2.5 points". */
  const points = (value: number) => t('points', { count: value, value: num(value) });
  /** A date as people write it: "3 Nov 2025". */
  const showDate = (date: string) =>
    format.date(new Date(`${date}T00:00:00`), { day: 'numeric', month: 'short', year: 'numeric' });
  /** Two dates as a range: "3 Nov 2025 to 14 Nov 2025". */
  const showRange = (start: string, end: string) =>
    t('dateRange', { start: showDate(start), end: showDate(end) });
  return { num, points, showDate, showRange, format };
}
