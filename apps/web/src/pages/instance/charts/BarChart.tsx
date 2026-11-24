import { useTranslation } from 'react-i18next';
import { useFormat } from '../../../i18n/index.ts';

/**
 * Bars, one for each of a run of weeks, in the colour of the app. The picture
 * is for looking at; the table under it holds the same figures for a screen
 * reader, and for anyone who wants the exact numbers.
 */
export function BarChart({
  title,
  categories,
  values,
}: {
  title: string;
  /** What each bar is, such as the week it starts. */
  categories: string[];
  values: number[];
}) {
  const { t } = useTranslation('instance');
  const format = useFormat();
  const width = 100;
  const height = 40;
  const top = Math.max(...values, 1);
  const slot = width / Math.max(values.length, 1);
  const total = values.reduce((sum, value) => sum + value, 0);

  return (
    <figure className="space-y-2">
      <figcaption className="flex items-baseline justify-between gap-2">
        <span className="font-medium">{title}</span>
        <span className="text-sm text-muted-foreground tabular-nums">{t('charts.total', { total: format.number(total) })}</span>
      </figcaption>
      <svg
        role="img"
        aria-label={t('charts.summary', { title, total, count: values.length })}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="h-16 w-full"
      >
        <line x1="0" x2={width} y1={height - 0.5} y2={height - 0.5} className="stroke-border" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        {values.map((value, index) => {
          const barHeight = (value / top) * (height - 2);
          return (
            <rect
              key={categories[index]}
              x={index * slot + slot * 0.15}
              y={height - 1 - barHeight}
              width={slot * 0.7}
              height={barHeight}
              className="fill-primary"
            />
          );
        })}
      </svg>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">{t('charts.showFigures')}</summary>
        <table className="mt-2 w-full">
          <caption className="sr-only">{t('charts.byWeek', { title })}</caption>
          <thead>
            <tr className="border-b text-left">
              <th scope="col" className="py-1 pr-3 font-medium">{t('charts.weekStarting')}</th>
              <th scope="col" className="py-1 text-right font-medium">{t('charts.meetings')}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {categories.map((category, index) => (
              <tr key={category}>
                <th scope="row" className="py-1 pr-3 text-left font-normal">{format.date(category)}</th>
                <td className="py-1 text-right tabular-nums">{values[index]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
