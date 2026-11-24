import { useTranslation } from 'react-i18next';
import { useFormat } from '../../../i18n/index.ts';

/**
 * The steps people go through, each a bar as long as its share of the first
 * step. The figures are written out beside every bar, so nothing depends on
 * seeing the picture.
 */
export function FunnelChart({ steps }: { steps: { id: string; label: string; count: number }[] }) {
  const { t } = useTranslation('instance');
  const format = useFormat();
  const first = steps[0]?.count ?? 0;
  return (
    <ol className="space-y-3">
      {steps.map((step, index) => {
        const share = first > 0 ? Math.round((step.count / first) * 100) : 0;
        return (
          <li key={step.id} className="space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <span>
                {index + 1}. {t(`funnel.steps.${step.id}`, { defaultValue: step.label })}
              </span>
              <span className="tabular-nums">
                <strong className="font-semibold">{format.number(step.count)}</strong>
                {index > 0 && <span className="text-muted-foreground"> {t('charts.shareOfSignUps', { share: format.number(share / 100, { style: 'percent' }) })}</span>}
              </span>
            </div>
            <div aria-hidden className="h-2 rounded-full bg-muted">
              <div className="h-2 rounded-full bg-primary" style={{ width: `${share}%` }} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
