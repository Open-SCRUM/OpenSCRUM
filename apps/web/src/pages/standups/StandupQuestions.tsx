import {
  MAX_STANDUP_QUESTION_LENGTH,
  MAX_STANDUP_QUESTIONS,
  MIN_STANDUP_QUESTIONS,
} from '@openscrum/shared';
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ErrorMessage } from '../../ui.tsx';
import { useStandupText } from './useStandupText.ts';

/**
 * Changes what the stand-up asks: two to five questions. They apply to the
 * days that come next, and to today if nobody has answered yet.
 */
export function StandupQuestions({
  questions,
  onSave,
  onClose,
}: {
  questions: string[];
  /** Resolves with a message if the server refused them. */
  onSave: (questions: string[]) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const { t } = useTranslation('standups');
  const text = useStandupText();
  // The built-in questions are shown in the person's language and saved as the built-in ones.
  const [draft, setDraft] = useState(() => questions.map(text.question));
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  return (
    <form
      className="max-w-xl space-y-3 rounded-lg border bg-card p-4"
      aria-label={t('questionsForm.label')}
      onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        const problem = await onSave(draft.map((question) => text.savedQuestion(question.trim())));
        setPending(false);
        setError(problem);
        if (!problem) onClose();
      }}
      onKeyDown={(event) => event.key === 'Escape' && onClose()}
    >
      <p className="text-sm text-muted-foreground">
        {t('questionsForm.hint', { min: MIN_STANDUP_QUESTIONS, max: MAX_STANDUP_QUESTIONS })}
      </p>
      <ul className="space-y-2">
        {draft.map((question, index) => (
          <li key={index} className="flex gap-2">
            <Input
              aria-label={t('questionsForm.question', { number: index + 1 })}
              value={question}
              maxLength={MAX_STANDUP_QUESTION_LENGTH}
              required
              autoFocus={index === draft.length - 1 && draft.length > questions.length}
              onChange={(event) =>
                setDraft(draft.map((entry, at) => (at === index ? event.target.value : entry)))
              }
            />
            {draft.length > MIN_STANDUP_QUESTIONS && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('questionsForm.remove', { number: index + 1 })}
                onClick={() => setDraft(draft.filter((_, at) => at !== index))}
              >
                <X />
              </Button>
            )}
          </li>
        ))}
      </ul>
      {draft.length < MAX_STANDUP_QUESTIONS && (
        <Button type="button" variant="outline" size="sm" onClick={() => setDraft([...draft, ''])}>
          <Plus />
          {t('questionsForm.add')}
        </Button>
      )}
      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          {t('questionsForm.save')}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('cancel', { ns: 'common' })}
        </Button>
      </div>
    </form>
  );
}
