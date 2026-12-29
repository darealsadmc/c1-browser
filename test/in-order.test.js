// Pairing two lists of the same things when either lacks some.
import assert from 'node:assert/strict';
import test from 'node:test';
import { inOrder } from '../src/in-order.js';

const apart = (a, b) => Math.abs(a.at - b.at) / 5000 + (a.is === b.is ? 0 : 0.01);
const pairs = (first, second) => {
  const list = (text) => [...text].map((is, n) => ({ is, at: Math.floor(n / 4), n }));
  return inOrder(list(first), list(second), apart).map(([a, b]) => `${a.is}${a.n}${b.is}${b.n}`);
};

test('the same things keep their order, also within one millisecond', () => {
  assert.deepEqual(pairs('aaa', 'aaa'), ['a0a0', 'a1a1', 'a2a2']);
  assert.deepEqual(pairs('', 'a'), []);
});

test('what one side lacks is left alone', () => {
  assert.deepEqual(pairs('abc', 'ac'), ['a0a0', 'c2c1']);
  assert.deepEqual(pairs('bc', 'abc'), ['b0b1', 'c1c2']);
});

test('two things that cannot be one are not paired', () => {
  assert.deepEqual(inOrder([{ at: 1 }], [{ at: 2 }], () => Infinity), []); // prettier-ignore
});

test('long lists are paired too, from the front', () => {
  const list = (length) => Array.from({ length }, (_, n) => ({ is: 'a', at: n * 3 }));
  const found = inOrder(list(3000), list(3000), apart);
  assert.equal(found.length, 3000);
  assert.ok(found.every(([a, b]) => a.at === b.at));
});
