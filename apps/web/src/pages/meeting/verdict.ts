import {
  cardNumber,
  EXTRA_CARDS,
  isNumeric,
  suggestEstimate,
  UNDERSTANDING_VALUES,
  type Understanding,
} from '@openscrum/shared';

/**
 * Whether a deck is evenly spaced numbers, such as 1 to 10, or 0, 0.5, 1 and
 * 1.5: the only cards whose average lands near a card, and so means
 * something. Fibonacci and powers of two are numbers too, but their average
 * ("9" between 8 and 13) is no card at all.
 */
export function isContinuous(cards: readonly string[]) {
  if (cards.length < 3 || !isNumeric(cards)) return false;
  const numbers = cards.map((card) => cardNumber(card)!).sort((a, b) => a - b);
  const step = numbers[1]! - numbers[0]!;
  return step > 0 && numbers.every((value, index) => index === 0 || Math.abs(value - numbers[index - 1]! - step) < 1e-9);
}

/** What revealed votes come to, for the verdict that leads after a reveal. */
export type Verdict = {
  /** How many voted with any card, ? and the break card included. */
  votes: number;
  /** The card the votes point to (see suggestEstimate), or null if nobody chose a card of the deck. */
  suggestion: string | null;
  /** Two or more voted, and all chose the same card of the deck. */
  agreed: boolean;
  /**
   * The votes fell on two or more cards of the deck, such as 5 and 8: not an
   * answer yet, but something to talk about.
   */
  split: boolean;
  /**
   * The lowest and highest card chosen, in the deck's order, leaving out ?
   * and the break card. Null if nobody chose a card of the deck.
   */
  range: { low: string; high: string } | null;
  /** The average vote, only for evenly spaced number cards (see isContinuous); else null. */
  average: number | null;
  /** How many chose each card, in deck order, then ? and the break card. Only cards someone chose. */
  counts: { card: string; count: number }[];
};

/** The verdict of revealed `votes` (each one a card) on a session with these `cards`. */
export function verdictOf(votes: readonly string[], cards: readonly string[]): Verdict {
  const numeric = isNumeric(cards);
  const place = (card: string) => (numeric ? cardNumber(card)! : cards.indexOf(card));
  const ofDeck = votes.filter((vote) => cards.includes(vote)).sort((a, b) => place(a) - place(b));
  const counts = [...cards, ...EXTRA_CARDS]
    .map((card) => ({ card, count: votes.filter((vote) => vote === card).length }))
    .filter(({ count }) => count > 0);
  const continuous = ofDeck.length > 0 && isContinuous(cards);

  return {
    votes: votes.length,
    suggestion: suggestEstimate(votes, cards),
    agreed: votes.length > 1 && ofDeck.length === votes.length && ofDeck.every((vote) => vote === ofDeck[0]),
    split: ofDeck.some((vote) => vote !== ofDeck[0]),
    range: ofDeck.length > 0 ? { low: ofDeck[0]!, high: ofDeck[ofDeck.length - 1]! } : null,
    average: continuous ? ofDeck.reduce((sum, vote) => sum + place(vote), 0) / ofDeck.length : null,
    counts,
  };
}

/** What revealed answers to refinement's "Do we understand this?" come to. */
export type Understood = {
  /** How many answered. */
  answers: number;
  /** How many gave each answer, from understanding it to not yet. Only answers someone gave. */
  counts: { value: Understanding; count: number }[];
  /** Two or more answered, and everyone understands it. */
  agreed: boolean;
  /** The answers differ: something to talk about before deciding. */
  split: boolean;
  /**
   * The least anyone understands it, which is as far as the team does: the
   * one answer when they all gave it, and null if nobody answered.
   */
  least: Understanding | null;
};

/** What these revealed answers to "Do we understand this?" come to. */
export function understandingOf(answers: readonly Understanding[]): Understood {
  const counts = UNDERSTANDING_VALUES.map((value) => ({
    value,
    count: answers.filter((answer) => answer === value).length,
  })).filter(({ count }) => count > 0);
  return {
    answers: answers.length,
    counts,
    agreed: answers.length > 1 && answers.every((answer) => answer === 'up'),
    split: counts.length > 1,
    least: counts.at(-1)?.value ?? null,
  };
}
