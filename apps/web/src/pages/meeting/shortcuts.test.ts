import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DECKS, EXTRA_CARDS } from '@openscrum/shared';
import { cardKey, cardShortcuts } from './shortcuts.ts';

const keys = (cards: readonly string[]) => [...cards, ...EXTRA_CARDS].map(cardKey);

describe('cardKey', () => {
  test('in a deck of numbers, a single-digit card is picked by its own digit', () => {
    assert.deepEqual(keys(DECKS.fibonacci.cards), ['0', '1', '2', '3', '5', '8', undefined, undefined, '?', 'c']);
    assert.deepEqual(keys(DECKS['powers-of-two'].cards), ['0', '1', '2', '4', '8', undefined, undefined, '?', 'c']);
  });

  test('gives no key to cards of more than one digit, or to ½', () => {
    assert.deepEqual(keys(DECKS['extended-fibonacci'].cards), [
      '0', undefined, '1', '2', '3', '5', '8', undefined, undefined, undefined, undefined, '?', 'c',
    ]);
  });

  test('numbers a deck without digits, such as T-shirt sizes, by position', () => {
    assert.deepEqual(keys(DECKS['t-shirt'].cards), ['1', '2', '3', '4', '5', '6', '?', 'c']);
  });
});

describe('cardShortcuts', () => {
  test('picks the card for each key, and has no key for a card without one', () => {
    const picked: string[] = [];
    const shortcuts = cardShortcuts([...DECKS.fibonacci.cards, ...EXTRA_CARDS], (card) => picked.push(card));
    assert.deepEqual(Object.keys(shortcuts), ['0', '1', '2', '3', '5', '8', '?', 'c']);
    shortcuts['5']!();
    shortcuts['c']!();
    assert.deepEqual(picked, ['5', '☕']);
  });
});
