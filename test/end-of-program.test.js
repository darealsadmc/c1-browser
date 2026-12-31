// A VM that asks before each read whether its program has ended. The program is the same each time, so the answer is
// too, wherever the program lies and also when its length was put into a variable. Such questions are no part of what
// the program does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// h = 7; k = 0; do h = h * 31 + x[k]; while (++k < x.length); return h
const PROGRAM = [1, 7, 2, 31, 3, 2, 4];
const answer = (x) => x.reduce((h, v) => (Math.imul(h, 31) + v) | 0, 7);
const vm =
  ({ make, code, ended, listEnded = 'm.k >= x.length' }) =>
  (x) => `(function (x) {
  var m = { p: 0, h: 0, k: 0, out: undefined, code: [${PROGRAM}] };
  ${make}
  function next() { if (${ended}) throw new Error('ended'); return ${code}[m.p++]; }
  var H = [,
    function () { m.h = next(); },
    function () { var by = next(); if (${listEnded}) throw new Error('empty'); m.h = Math.imul(m.h, by) + x[m.k] | 0; },
    function () { var to = next(); if (++m.k < x.length) m.p = to; },
    function () { m.out = m.h; },
  ];
  while (${ended.replace('>=', '<')} && m.out === undefined) H[next()]();
  return m.out;
})(${JSON.stringify(x)})`;
const FORMS = {
  'the program in a variable': { make: 'var C = m.code;', code: 'C', ended: 'm.p >= C.length' },
  'the program in an object that changes': { make: '', code: 'm.code', ended: 'm.p >= m.code.length' },
  'the length in a variable': { make: 'var size = m.code.length;', code: 'm.code', ended: 'm.p >= size' },
  'a number in a variable': { make: `var MOST = ${PROGRAM.length};`, code: 'm.code', ended: 'm.p >= MOST' },
};
const INPUT = [3, 5, 8, 13];
for (const [name, form] of Object.entries(FORMS))
  test(`a check for the end of the program is left out: ${name}`, { skip }, async () => {
    const script = vm(form)(INPUT);
    assert.equal((0, eval)(script), answer(INPUT));
    const [records] = await traceOf(script);
    const choice = await chooseVm(records, resultOf);
    const { state, why } = readingOf(choice);
    assert.equal(state, 'checked', why.join('; '));
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    assert.doesNotMatch(code, /\.code\b|size|MOST/, code);
    // The length of the input is no table of the interpreter: another input has another one.
    assert.match(code, /\.length/, code);
  });
