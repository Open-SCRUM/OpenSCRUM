import { DEFAULT_STANDUP_QUESTIONS, type StandupOrder } from '@openscrum/shared';
import { useTranslation } from 'react-i18next';
import { useFormat } from '../../i18n/index.ts';

/** The keys of the built-in questions in the message files, in the order of `DEFAULT_STANDUP_QUESTIONS`. */
const QUESTION_KEYS = ['yesterday', 'today', 'blockers'] as const;

/** The words of the stand-up pages that more than one of them use. */
export function useStandupText() {
  const { t } = useTranslation('standups');
  const format = useFormat();

  /**
   * A question in the person's language. Questions are kept as the text they
   * were made with, so a built-in one is recognised by its English wording;
   * anything a team typed stays as typed.
   */
  const question = (text: string) => {
    const index = DEFAULT_STANDUP_QUESTIONS.indexOf(text);
    const key = QUESTION_KEYS[index];
    return key ? t(`questions.${key}`) : text;
  };

  /** The other way round: a built-in question as it was shown is saved as the built-in one. */
  const savedQuestion = (text: string) => {
    const index = QUESTION_KEYS.findIndex((key) => t(`questions.${key}`) === text);
    return DEFAULT_STANDUP_QUESTIONS[index] ?? text;
  };

  /** A day written out: "Friday 21 November 2025". */
  const dayLabel = (day: string) => {
    const [year, month, date] = day.split('-').map(Number) as [number, number, number];
    const at = new Date(Date.UTC(year, month - 1, date));
    const part = (options: Intl.DateTimeFormatOptions) => format.date(at, { ...options, timeZone: 'UTC' });
    return t('day.label', {
      weekday: part({ weekday: 'long' }),
      day: date,
      month: part({ month: 'long' }),
      year,
    });
  };

  /** "Alphabetical" or "Shuffled". */
  const orderName = (order: StandupOrder) => t(`order.${order}`);

  return { question, savedQuestion, dayLabel, orderName };
}
