import { useState } from 'react';
import { Input } from '@/components/ui/input';

/**
 * A number that is saved when the person leaves the field (or presses Enter),
 * not on every key, so that someone else's change arriving over the live
 * connection never overwrites what is being typed. `value` is what is saved;
 * empty means none, if `allowEmpty`.
 */
export function NumberInput({
  label,
  value,
  onCommit,
  min = 0,
  max,
  step = 1,
  placeholder,
  allowEmpty = false,
  className,
}: {
  /**
   * Names the field for people who cannot see where it is. Left out inside a
   * `<label>`, whose visible words name it instead (2.5.3).
   */
  label?: string;
  value: number | null;
  onCommit: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  allowEmpty?: boolean;
  className?: string;
}) {
  // undefined while the person is not typing.
  const [draft, setDraft] = useState<string>();

  const commit = () => {
    if (draft === undefined) return;
    setDraft(undefined);
    const typed = draft.trim();
    if (typed === '') {
      if (allowEmpty && value !== null) onCommit(null);
      return;
    }
    const number = Number(typed);
    if (Number.isFinite(number) && number !== value) onCommit(number);
  };

  return (
    <Input
      type="number"
      inputMode="decimal"
      aria-label={label}
      className={className}
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      value={draft ?? (value === null ? '' : String(value))}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') setDraft(undefined);
      }}
    />
  );
}
