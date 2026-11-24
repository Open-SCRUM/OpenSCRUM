import {
  cardsProblem,
  DECKS,
  deckOf,
  EXTRA_CARDS,
  MAX_CARD_LENGTH,
  MAX_CARDS,
  parseCards,
  type Deck,
} from '@openscrum/shared';
import type { TFunction } from 'i18next';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

const decks = Object.keys(DECKS) as Deck[];

/**
 * What is wrong with a set of cards, in the language in use. It says what
 * `cardsProblem` in the shared package says, which is in English, in the same
 * order of checks.
 */
function problemOf(cards: readonly string[], t: TFunction) {
  if (!cardsProblem(cards)) return undefined;
  if (cards.some((card) => card === '' || card !== card.trim() || card.includes(','))) {
    return t('cards.problem.commas');
  }
  if (cards.length < 2) return t('cards.problem.few');
  if (cards.length > MAX_CARDS) return t('cards.problem.many', { max: MAX_CARDS });
  if (cards.some((card) => (EXTRA_CARDS as readonly string[]).includes(card))) {
    return t('cards.problem.extra');
  }
  if (cards.some((card) => [...card].length > MAX_CARD_LENGTH)) {
    return t('cards.problem.long', { max: MAX_CARD_LENGTH });
  }
  return t('cards.problem.duplicate');
}

/**
 * A choice of cards for planning poker: one of the built-in decks, or a set
 * typed in with commas. `onChange` gets the cards as typed, which may not be
 * usable yet; check them with `cardsProblem` before saving them. To show
 * different cards from outside, give the picker a new `key`.
 */
export function CardsPicker({
  cards,
  onChange,
  disabled,
}: {
  cards: readonly string[];
  onChange: (cards: string[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation('planning');
  const id = useId();
  /** A deck's name and range, e.g. "Fibonacci (0–21)". */
  const describe = (deck: Deck) => {
    const { cards } = DECKS[deck];
    return t('cards.deckRange', {
      name: t(`cards.deck.${deck}`),
      from: cards[0],
      to: cards[cards.length - 1],
    });
  };
  // Whether a custom set is chosen is kept apart from the cards themselves,
  // so typing cards that happen to match a deck does not switch the choice.
  const [custom, setCustom] = useState(!deckOf(cards));
  const [text, setText] = useState(cards.join(', '));
  const problem = custom ? problemOf(parseCards(text), t) : undefined;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <Label htmlFor={id} className="shrink-0">
          {t('cards.label')}
        </Label>
        <NativeSelect
          id={id}
          className="min-w-0 flex-1"
          disabled={disabled}
          value={custom ? 'custom' : deckOf(cards)}
          onChange={(event) => {
            const choice = event.target.value;
            if (choice === 'custom') {
              setCustom(true);
              onChange(parseCards(text));
            } else {
              setCustom(false);
              setText(DECKS[choice as Deck].cards.join(', '));
              onChange([...DECKS[choice as Deck].cards]);
            }
          }}
        >
          {decks.map((deck) => (
            <NativeSelectOption key={deck} value={deck}>
              {describe(deck)}
            </NativeSelectOption>
          ))}
          <NativeSelectOption value="custom">{t('cards.custom')}</NativeSelectOption>
        </NativeSelect>
      </div>
      {custom && (
        <div className="space-y-1.5">
          <Input
            aria-label={t('cards.customLabel')}
            aria-describedby={`${id}-hint`}
            aria-invalid={Boolean(problem)}
            disabled={disabled}
            placeholder={t('cards.placeholder')}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              onChange(parseCards(event.target.value));
            }}
          />
          <p
            id={`${id}-hint`}
            className={problem ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}
          >
            {problem ?? t('cards.hint')}
          </p>
        </div>
      )}
    </div>
  );
}
