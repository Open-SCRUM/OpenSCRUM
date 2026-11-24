import {
  healthTrendVerdict,
  healthVerdict,
  HEALTH_RATINGS,
  type HealthAreaResult,
  type HealthRating,
} from '@openscrum/shared';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { useHealthText } from './useHealthText.ts';

/**
 * A rating's colours, from the state colours: its tint, for a badge and for
 * the choice before it is chosen, and its fill once it is. The rating is
 * always written out too, so colour is never the only sign.
 */
export const ratingStyle: Record<HealthRating, string> = {
  green: 'border-transparent bg-success-soft text-success-text',
  amber: 'border-transparent bg-warning-soft text-warning-text',
  red: 'border-transparent bg-danger-soft text-danger-text',
};

export const ratingChosenStyle: Record<HealthRating, string> = {
  green: 'border-success bg-success text-on-fill',
  amber: 'border-warning bg-warning text-warning-foreground',
  red: 'border-danger bg-danger text-on-fill',
};

const barStyle: Record<HealthRating, string> = {
  green: 'bg-success',
  amber: 'bg-warning',
  red: 'bg-danger',
};

/** The colour that best stands for the votes, written out: "Green", "Amber", "Red" or "No votes". */
export function Verdict({ result }: { result: HealthAreaResult }) {
  const { t } = useTranslation('health-checks');
  const text = useHealthText();
  const verdict = healthVerdict(result.ratings);
  if (!verdict) return <span className="text-sm text-muted-foreground">{t('noVotes')}</span>;
  return (
    <Badge variant="outline" className={ratingStyle[verdict]}>
      {text.rating(verdict)}
    </Badge>
  );
}

/**
 * How the votes on an area were spread: a bar split into green, amber and red,
 * with the counts written out underneath for everyone who cannot see colour.
 */
export function Spread({ result, className }: { result: HealthAreaResult; className?: string }) {
  const { t } = useTranslation('health-checks');
  const text = useHealthText();
  const trend = healthTrendVerdict(result.trends);
  return (
    <div className={cn('space-y-1', className)}>
      {result.votes > 0 && (
        <div aria-hidden className="flex h-2.5 gap-px overflow-hidden rounded-full bg-raised">
          {HEALTH_RATINGS.map((rating) =>
            result.ratings[rating] > 0 ? (
              <span
                key={rating}
                className={barStyle[rating]}
                style={{ width: `${(result.ratings[rating] / result.votes) * 100}%` }}
              />
            ) : null,
          )}
        </div>
      )}
      <p className="text-sm text-fg-muted">
        {result.votes === 0 ? t('noVotes') : text.resultLine(result)}
        {trend && ` · ${text.trendInline(trend)}`}
      </p>
    </div>
  );
}
