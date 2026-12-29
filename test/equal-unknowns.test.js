// Parts that `prove` cannot calculate: two readings of one place are one value, two calls are not.
import assert from 'node:assert/strict';
import test from 'node:test';
import { equal } from '../src/equal.js';
import { formulaOf } from '../src/expression.js';

const verdict = async (a, b) => (await equal(formulaOf(a), formulaOf(b))).verdict;
const todo = 'Proof that two formulas are equal';

for (const [a, b] of [
  ['x === y ? r[x] : 0', 'x === y ? r[y] : 0'],
  ['x === 1 ? r[x] : 0', 'x === 1 ? r[1] : 0'],
  ['r[x + 1]', 'r[1 + x]'],
  ["r['1']", 'r[1]'],
  ['s.charCodeAt(x)', 's.charCodeAt(x + 0)'],
])
  test(`no impossible input refutes ${a} and ${b}`, { todo }, async () => {
    assert.notEqual(await verdict(a, b), 'refuted');
  });

test('two calls of Math.random are not proven to give the same', { todo }, async () => {
  assert.notEqual(await verdict('Math.random()', 'Math.random()'), 'proven');
});
