import { Dices, MessageCircleQuestion, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { Button } from '../../ui.tsx';

/**
 * The icebreaker question at the start of a retrospective, which everyone sees.
 * The host (`canChange`) can show another question or skip it; once skipped,
 * they can add one again. Changes reach everyone over the retrospective's socket.
 */
export function Icebreaker({
  question,
  canChange,
  large,
  onChange,
}: {
  /** The question's number, or null for none. */
  question: number | null;
  canChange: boolean;
  /** On a shared screen. */
  large?: boolean;
  onChange: (body: { skip?: boolean }) => void;
}) {
  const { t } = useTranslation('retrospectives');

  if (question === null) {
    return canChange && !large ? (
      <div>
        <Button variant="ghost" size="sm" onClick={() => onChange({})}>
          <MessageCircleQuestion />
          {t('icebreaker.add')}
        </Button>
      </div>
    ) : null;
  }

  return (
    <section
      aria-labelledby="icebreaker-heading"
      className={cn('space-y-2 rounded-xl border bg-card p-4', large && 'p-6')}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-1">
          <h2
            id="icebreaker-heading"
            className={cn('text-sm font-medium text-muted-foreground', large && 'text-lg')}
          >
            {t('icebreaker.title')}
          </h2>
          <p aria-live="polite" className={cn('text-lg font-semibold', large && 'text-3xl')}>
            {t(`icebreakers.q${question}`)}
          </p>
          {!large && <p className="text-sm text-muted-foreground">{t('icebreaker.hint')}</p>}
        </div>
        {canChange && !large && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => onChange({})}>
              <Dices />
              {t('icebreaker.reroll')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onChange({ skip: true })}>
              <X />
              {t('icebreaker.skip')}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
