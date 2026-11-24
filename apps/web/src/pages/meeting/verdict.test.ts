import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DECKS } from '@openscrum/shared';
import { isContinuous, understandingOf, verdictOf } from './verdict.ts';

const fibonacci = DECKS.fibonacci.cards;
const tShirt = DECKS['t-shirt'].cards;

describe('isContinuous', () => {
  test('is true for evenly spaced numbers, in any order', () => {
    assert.equal(isContinuous(['1', '2', '3', '4', '5']), true);
    assert.equal(isContinuous(['0', '½', '1', '1.5', '2']), true);
    assert.equal(isContinuous(['3', '1', '2']), true);
  });

  test('is false for Fibonacci, powers of two, words, and too few cards', () => {
    assert.equal(isContinuous(fibonacci), false);
    assert.equal(isContinuous(DECKS['powers-of-two'].cards), false);
    assert.equal(isContinuous(tShirt), false);
    assert.equal(isContinuous(['1', '2']), false);
  });
});

describe('verdictOf', () => {
  test('agrees when two or more chose the same card', () => {
    const verdict = verdictOf(['5', '5', '5'], fibonacci);
    assert.equal(verdict.agreed, true);
    assert.equal(verdict.suggestion, '5');
    assert.deepEqual(verdict.range, { low: '5', high: '5' });
    assert.deepEqual(verdict.counts, [{ card: '5', count: 3 }]);
  });

  test('does not call one vote, or a ? beside the same card, agreed', () => {
    assert.equal(verdictOf(['5'], fibonacci).agreed, false);
    assert.equal(verdictOf(['5', '5', '?'], fibonacci).agreed, false);
  });

  test('is split when the votes fell on two or more cards of the deck', () => {
    const verdict = verdictOf(['5', '8'], fibonacci);
    assert.equal(verdict.split, true);
    assert.equal(verdict.agreed, false);
    assert.deepEqual(verdict.range, { low: '5', high: '8' });
    assert.equal(verdictOf(['8', '5', '?', '☕'], fibonacci).split, true);
  });

  test('is not split when everyone agreed, one voted, or the rest chose ? or the break card', () => {
    assert.equal(verdictOf(['5', '5', '5'], fibonacci).split, false);
    assert.equal(verdictOf(['5'], fibonacci).split, false);
    assert.equal(verdictOf(['5', '5', '?'], fibonacci).split, false);
    assert.equal(verdictOf(['?', '☕'], fibonacci).split, false);
  });

  test('gives the spread from the lowest to the highest card, leaving out ? and the break card', () => {
    const verdict = verdictOf(['13', '5', '8', '?', '☕'], fibonacci);
    assert.equal(verdict.agreed, false);
    assert.deepEqual(verdict.range, { low: '5', high: '13' });
    assert.equal(verdict.suggestion, '8');
  });

  test('orders the spread by the deck for cards with words', () => {
    assert.deepEqual(verdictOf(['XL', 'S', 'M'], tShirt).range, { low: 'S', high: 'XL' });
  });

  test('counts only the cards someone chose, in deck order, then ? and the break card', () => {
    assert.deepEqual(verdictOf(['☕', '8', '3', '8', '?'], fibonacci).counts, [
      { card: '3', count: 1 },
      { card: '8', count: 2 },
      { card: '?', count: 1 },
      { card: '☕', count: 1 },
    ]);
  });

  test('averages only evenly spaced number cards', () => {
    assert.equal(verdictOf(['5', '8', '13'], fibonacci).average, null);
    assert.equal(verdictOf(['M', 'L'], tShirt).average, null);
    assert.equal(verdictOf(['1', '2', '4', '?'], ['1', '2', '3', '4', '5']).average, 7 / 3);
    assert.equal(verdictOf(['½', '1'], ['0', '½', '1', '1.5']).average, 0.75);
  });

  test('has no suggestion or spread when nobody chose a card of the deck', () => {
    const verdict = verdictOf(['?', '☕'], fibonacci);
    assert.equal(verdict.suggestion, null);
    assert.equal(verdict.range, null);
    assert.equal(verdict.agreed, false);
    assert.equal(verdict.votes, 2);
  });
});

describe('understandingOf', () => {
  test('agrees when two or more answered and everyone understands it', () => {
    const understood = understandingOf(['up', 'up', 'up']);
    assert.equal(understood.agreed, true);
    assert.equal(understood.split, false);
    assert.equal(understood.least, 'up');
    assert.deepEqual(understood.counts, [{ value: 'up', count: 3 }]);
  });

  test('does not call one answer, or everyone not understanding it, agreed', () => {
    assert.equal(understandingOf(['up']).agreed, false);
    assert.equal(understandingOf(['down', 'down']).agreed, false);
    assert.equal(understandingOf(['down', 'down']).split, false);
  });

  test('is split when the answers differ, and is only as far as the least anyone understands', () => {
    const understood = understandingOf(['down', 'up', 'sideways', 'up', 'up']);
    assert.equal(understood.split, true);
    assert.equal(understood.agreed, false);
    assert.equal(understood.least, 'down');
    assert.equal(understood.answers, 5);
  });

  test('counts only the answers someone gave, from understanding it to not yet', () => {
    assert.deepEqual(understandingOf(['sideways', 'up', 'up', 'sideways', 'up']).counts, [
      { value: 'up', count: 3 },
      { value: 'sideways', count: 2 },
    ]);
  });

  test('has nothing to say with no answers', () => {
    const understood = understandingOf([]);
    assert.equal(understood.answers, 0);
    assert.deepEqual(understood.counts, []);
    assert.equal(understood.least, null);
    assert.equal(understood.agreed, false);
    assert.equal(understood.split, false);
  });
});
