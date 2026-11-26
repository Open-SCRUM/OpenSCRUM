import { RETRO_TEMPLATES, type RetroColumn } from '@openscrum/shared';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { useRetroText } from './useRetroText.ts';

/**
 * Chooses the board a retrospective starts with: each built-in template with
 * when to use it and a preview of its columns, then custom columns. `value`
 * is a template's id, or `custom`.
 */
export function TemplatePicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation('retrospectives');
  const text = useRetroText();
  const name = useId();

  const options = [
    ...RETRO_TEMPLATES.map((template) => ({
      id: template.id as string,
      title: text.template(template.id),
      hint: t(`templateHints.${template.id}`),
      columns: (template.columns as readonly RetroColumn[]).map((column) => text.column(column).name),
    })),
    { id: 'custom', title: t('start.custom'), hint: t('picker.customHint'), columns: [] as string[] },
  ];

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm text-muted-foreground">{label}</legend>
      {/* A long list: it scrolls on its own, so the rest of the form stays in reach. */}
      <div className="max-h-80 space-y-1.5 overflow-y-auto rounded-lg border border-hairline p-1.5">
        {options.map((option) => {
          const chosen = option.id === value;
          return (
            <label
              key={option.id}
              className={cn(
                'flex cursor-pointer items-start gap-3 rounded-md border p-2.5 transition-colors',
                chosen ? 'border-primary bg-primary/5' : 'border-transparent hover:bg-muted/60',
              )}
            >
              <input
                type="radio"
                name={name}
                value={option.id}
                checked={chosen}
                onChange={() => onChange(option.id)}
                className="mt-1 accent-primary"
              />
              <span className="min-w-0 space-y-1">
                <span className="block text-sm font-medium">{option.title}</span>
                <span className="block text-xs text-muted-foreground">{option.hint}</span>
                {option.columns.length > 0 && (
                  <span className="flex flex-wrap gap-1">
                    <span className="sr-only">{t('picker.columns', { columns: option.columns.join(', ') })}</span>
                    {option.columns.map((column) => (
                      <span
                        key={column}
                        aria-hidden
                        className="rounded border border-hairline bg-raised px-1.5 py-0.5 text-xs text-fg-secondary"
                      >
                        {column}
                      </span>
                    ))}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
