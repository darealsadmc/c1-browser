// The letter that differs first in both sides of a row, as the detail of Diff marks it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { firstApart } from '../interface/first-apart.js';

for (const [name, x, y, a, b, isBytes] of [
  ['one letter in the middle', '{"n":1}', '{"n":2}', ['{"n":', '1', '}'], ['{"n":', '2', '}']],
  ['the first letter', 'ab', 'cb', ['', 'a', 'b'], ['', 'c', 'b']],
  ['one that ends first', 'ab', 'abc', ['ab', '', ''], ['ab', 'c', '']],
  ['an empty one', '', 'c', ['', '', ''], ['', 'c', '']],
  ['signs of two halves that begin alike', 'a😀b', 'a😁b', ['a', '😀', 'b'], ['a', '😁', 'b']],
  ['a sign against a letter', 'a😀b', 'axb', ['a', '😀', 'b'], ['a', 'x', 'b']],
  ['a whole byte', '01 c7 02', '01 c8 02', ['01 ', 'c7', ' 02'], ['01 ', 'c8', ' 02'], true],
  ['a whole byte behind a cut', '…01 c7', '…01 08', ['…01 ', 'c7', ''], ['…01 ', '08', ''], true],
  ['bytes that end first', '01', '01 08', ['01', '', ''], ['01 ', '08', ''], true],
])
  test(name, () => assert.deepEqual(firstApart(x, y, isBytes), [a, b]));

test('texts that are the same have no such letter', () => assert.equal(firstApart('a', 'a'), null));
