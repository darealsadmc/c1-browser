// Questions that junk code asks: only an answer that holds for every value counts, not one that was always seen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alwaysSays, areSame, askPlace } from '../src/always.js';
import { num } from '../src/formula.js';

const v = ['var', 'v'];
const masked = (a, mask) => ['&', a, num(mask)];
const x = masked(['*', ['^', v, num(23)], num(31)], 65535);
const isEven = (f) => ['===', ['%', f, num(2)], num(0)];

test('an answer is known only if it holds for every value', () => {
  assert.equal(alwaysSays(isEven(['+', ['*', x, x], x])), true);
  assert.equal(alwaysSays(['===', ['%', ['+', ['*', x, x], x], num(2)], num(1)]), false);
  assert.equal(alwaysSays(['>', x, num(65535)]), false);
  // One value of 65,536 says otherwise.
  assert.equal(alwaysSays(['===', x, num(65535)]), null);
  assert.equal(alwaysSays(['>', x, num(0)]), null);
  // Only what the mask lets through is tried: an even mask gives even numbers.
  assert.equal(alwaysSays(isEven(masked(v, 254))), true);
  assert.equal(alwaysSays(isEven(masked(v, 255))), null);
});

test('nothing is said about a value without bounds, or about two of them', () => {
  assert.equal(alwaysSays(isEven(['+', ['*', v, v], v])), null);
  assert.equal(alwaysSays(['===', masked(v, 1), ['var', 'w']]), null);
  assert.equal(alwaysSays(['>=', masked(v, 7), masked(['var', 'w'], 0)]), null);
  assert.equal(alwaysSays(num(1)), null);
});

test('two keys behind one value are apart for a number and for a text, or nothing is said', () => {
  const plus = (f, ...more) => more.reduce((sum, n) => ['+', sum, num(n)], f);
  assert.equal(areSame(plus(v, 2, 1), plus(v, 2, 1)), true);
  assert.equal(areSame(plus(v, 2, 1), plus(v, 2, 4, 2)), false);
  assert.equal(areSame(v, plus(v, 1)), false);
  // 3 and 3 for a number, "21" and "3" for a text.
  assert.equal(areSame(plus(v, 2, 1), plus(v, 3)), null);
  // 3 and 12 for a number, "12" and "12" for a text.
  assert.equal(areSame(plus(v, 1, 2), plus(v, 12)), null);
  assert.equal(areSame(plus(v, 1), plus(['var', 'w'], 1)), null);
  assert.equal(areSame(num(4), num(4)), true);
  // What names a place is its text.
  assert.equal(areSame(num(4), num('4')), true);
  assert.equal(areSame(num(NaN), num(NaN)), true);
  assert.equal(areSame(num(-0), num(0)), true);
  assert.equal(areSame(num(4), num('04')), false);
  assert.equal(areSame(plus(v, 1), ['text', plus(v, 1)]), true);
});

test('a number and a text are asked for as names', () => {
  assert.deepEqual(askPlace(v, ['text', ['var', 'w']]), ['===', ['text', v], ['text', ['var', 'w']]]);
  assert.deepEqual(askPlace(num(4), ['+', num('4'), v]), ['===', num('4'), ['+', num('4'), v]]);
  assert.deepEqual(askPlace(v, num(4)), ['===', v, num(4)]);
});
