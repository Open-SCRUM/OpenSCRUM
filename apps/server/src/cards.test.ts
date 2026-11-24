import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  cardNumber,
  cardsProblem,
  DECKS,
  deckOf,
  isNumeric,
  parseCards,
  summariseVotes,
} from '@openscrum/shared';

const fibonacci = DECKS.fibonacci.cards;
const tShirt = DECKS['t-shirt'].cards;

describe('cards and vote summaries', () => {
  test('the built-in decks are recognised from their cards', () => {
    for (const [name, deck] of Object.entries(DECKS)) assert.equal(deckOf(deck.cards), name);
    assert.equal(deckOf(['0', '1', '2']), undefined);
    assert.equal(deckOf([...fibonacci].reverse()), undefined);
  });

  test('cards typed with commas', () => {
    assert.deepEqual(parseCards(' 1, 2,,3 , 2, '), ['1', '2', '3']);
    assert.deepEqual(parseCards(''), []);
  });

  test('what is wrong with a set of cards', () => {
    for (const deck of Object.values(DECKS)) assert.equal(cardsProblem(deck.cards), undefined);
    assert.equal(cardsProblem(['1', '½', 'XXL', 'Big']), undefined);
    assert.match(cardsProblem(['1'])!, /at least two/);
    assert.match(cardsProblem(['1', '☕'])!, /added for you/);
    assert.match(cardsProblem(['1', 'Large'])!, /4 characters/);
    assert.match(cardsProblem(['1', '1'])!, /only be used once/);
    assert.match(cardsProblem(['1', ''])!, /commas/);
  });

  test('which cards are numbers', () => {
    assert.equal(cardNumber('13'), 13);
    assert.equal(cardNumber('½'), 0.5);
    assert.equal(cardNumber('1.5'), 1.5);
    assert.equal(cardNumber('M'), null);
    assert.equal(cardNumber('?'), null);
    for (const deck of ['fibonacci', 'extended-fibonacci', 'powers-of-two'] as const) {
      assert.equal(isNumeric(DECKS[deck].cards), true);
    }
    assert.equal(isNumeric(tShirt), false);
    assert.equal(isNumeric(['1', '2', 'Big']), false);
  });

  test('numeric votes are averaged', () => {
    assert.equal(summariseVotes(['3', '5', '8', '?'], fibonacci), 'Average 5.3');
    assert.equal(summariseVotes(['½', '1'], DECKS['extended-fibonacci'].cards), 'Average 0.8');
    assert.equal(summariseVotes(['?', '☕'], fibonacci), 'No numeric votes');
    assert.equal(summariseVotes(['5', '5'], fibonacci), 'Everyone chose 5');
  });

  test('other votes are summed up by the most common card', () => {
    assert.equal(summariseVotes(['M', 'L', 'M', '?'], tShirt), 'Most common: M');
    assert.equal(summariseVotes(['L', 'S', '?'], tShirt), 'Most common: S and L');
    assert.equal(summariseVotes(['XL', 'M', 'S'], tShirt), 'Most common: S, M and XL');
    assert.equal(summariseVotes(['?', '☕'], tShirt), 'No votes to count');
    assert.equal(summariseVotes(['M', 'M'], tShirt), 'Everyone chose M');
    // A custom set with a word in it is not numeric, even if most cards are.
    assert.equal(summariseVotes(['1', '2', '2', 'Big'], ['1', '2', 'Big']), 'Most common: 2');
  });
});
