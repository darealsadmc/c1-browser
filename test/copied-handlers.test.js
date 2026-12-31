// Handlers that a VM makes anew before each use, so that there are several copies of each at the same time (260).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asm } from '../bench/input-choices.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { joinCopies } from '../src/same-code.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const remaking = (names) => `(function (x) {
  const c = ${JSON.stringify(asm('1 7 3 1 9 2 L: 1 4 3 1 11 6 L 3 2 5'))};
  let p = 0, h = 77, i = 0, n = 0, on = true;
  const T = { 1: 'h = Math.imul(h, 31) + c[@] | 0; p = @ + 1;', 2: 'h = h ^ x[0]; p = @;', 3: 'h = h * 3 | 0; p = @;',
    5: 'on = false;', 6: 'i = i + 1; if (i < x[1]) p = c[@]; else p = @ + 1;' }, H = [];
  const make = (o) => {
    const name = ${names};
    H[o] = eval('(function (' + name + ') { ' + T[o].split('@').join(name) + ' })');
  };
  for (const o in T) make(o);
  while (on) { const o = c[p]; make(o); H[o](p + 1); }
  return h;
})([5, 14])`;
for (const [name, names] of [
  ['one name', "'a'"],
  ['a new name each time', "'a' + (n++ * 7919 % 100003).toString(36)"],
  ['two names in turn', "['a', 'b'][n++ % 2]"],
  ['three names in turn', "['a', 'b', 'cde'][n++ % 3]"],
])
  test(`handlers that are made anew are read: ${name}`, { skip }, async () => {
    const [records] = await traceOf(remaking(names));
    const reading = readingOf(await chooseVm(records, resultOf));
    assert.match(reading.state, /^(checked|fits|assumed)$/, JSON.stringify(reading));
  });

const codeOf = (number, script, name, heads = [], constants = []) => {
  const at = new Map([[0, { offset: 0, name, operands: [], next: 1 }]]);
  return [number, { number, script, start: 0, end: 9, params: 1, at, heads: new Set(heads), constants }];
};
test('copies get the number of the first one, and nothing else does', () => {
  const codes = new Map([
    codeOf(1, 1, 'Return'),
    codeOf(2, 2, 'Return'),
    codeOf(3, 3, 'LdaZero'),
    codeOf(4, 4, 'Return', [0]),
    codeOf(5, 5, 'Return'),
    codeOf(6, 1, 'Return'),
  ]);
  joinCopies(codes, 5);
  // 4 has a loop, 5 is the dispatcher, and 6 stands in the same script as the first.
  assert.deepEqual([...codes.values()].map((c) => c.number), [1, 1, 3, 4, 5, 6]); // prettier-ignore
});
test('functions with other numbers that JSON has no word for are no copies', () => {
  const numbers = [Infinity, -Infinity, NaN, null, -0, 0];
  const codes = new Map(numbers.map((v, n) => codeOf(n + 1, n + 1, 'LdaConstant', [], [v])));
  joinCopies(codes);
  assert.deepEqual([...codes.values()].map((c) => c.number), [1, 2, 3, 4, 5, 6]); // prettier-ignore
});
