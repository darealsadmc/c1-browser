// Programs whose numbers lie in a text from the end to the beginning, or as a list of texts, `'2.7.0'.split('.')`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// r1 = 7; do { r1 = (r1 ^ x) * 31; x = x + 3; r2-- } while (r2); return r1
const PROGRAM = [1, 7, 2, 1, 3, 1, 3, 0, 4, 1, 31, 5, 2, 1, 3, 0, 1, 3, 6, 2, 0, 3, 2, 1, 255, 6, 2, 2, 3, 2, 7, 4, 8];
const BACK = PROGRAM.toReversed();
const hex = (n) => n.toString(16).padStart(2, '0');
const letters = (all) => all.map((n) => String.fromCharCode(n + 40)).join('');
const vm = (setup, read, x = 5) => `(function (x) {
  const T = ${setup}, S = [], R = [x, 0, 6];
  let p = 0, on = true, out;
  const next = () => { const n = p++; return ${read}; };
  const H = [,
    () => { const v = next(); S.push(v === 255 ? -1 : v); },
    () => { R[next()] = S.pop(); },
    () => { S.push(R[next()]); },
    () => { S.push(S.pop() ^ S.pop()); },
    () => { S.push(Math.imul(S.pop(), S.pop())); },
    () => { S.push(S.pop() + S.pop() | 0); },
    () => { const to = next(); if (S.pop()) p = to; },
    () => { out = R[1]; on = false; },
  ];
  while (on) H[next()]();
  return out;
})(${x})`;
const readingFor = async (script) => {
  const choice = await chooseVm((await traceOf(script))[0], resultOf);
  const { lifted, explained } = choice.chosen ?? {};
  return { choice, ...readingOf(choice), code: lifted && decompile(lifted, explained).code };
};

const DOTS = `'${PROGRAM.join('.')}'.split('.')`;
const FORMS = {
  'a list read with at': [`[${PROGRAM}]`, 'T.at(n)'],
  'split and +': [DOTS, '+T[n]'],
  'split and - 0': [DOTS, 'T[n] - 0'],
  'split and Number': [DOTS, 'Number(T[n])'],
  'match and +': [`'${PROGRAM.join(';')}'.match(/\\d+/g)`, '+T[n]'],
  'a list of texts': [JSON.stringify(PROGRAM.map(String)), '+T[n]'],
};
const DIGITS = `'${BACK.map(hex).join('')}'`;
const LETTERS = JSON.stringify(letters(BACK));
// `T[END - n]` does not say which of the two is the position, so the code keeps how it is read. It is right.
const LONG = 'a list, with a variable for its end';
// Read from the end: the address goes down while the position goes up.
const BACKWARDS = {
  'digits, slice': [DIGITS, 'parseInt(T.slice(T.length - 2 - n * 2, T.length - n * 2), 16)'],
  'digits, substring': [DIGITS, 'parseInt(T.substring(T.length - 2 - n * 2, T.length - n * 2), 16)'],
  'digits, substr from the end': [DIGITS, 'parseInt(T.substr(-2 - n * 2, 2), 16)'],
  'letters, charCodeAt': [LETTERS, 'T.charCodeAt(T.length - 1 - n) - 40'],
  'letters, at': [LETTERS, 'T.at(-1 - n).charCodeAt(0) - 40'],
  'a list, at': [`[${BACK}]`, 'T.at(-1 - n)'],
  'a list, by its length': [`[${BACK}]`, 'T[T.length - 1 - n]'],
  'a list, by a number': [`[${BACK}]`, `T[${BACK.length - 1} - n]`],
  [LONG]: [`[${BACK}], END = T.length - 1`, 'T[END - n]'],
};
for (const [name, [setup, read]] of Object.entries({ ...FORMS, ...BACKWARDS }))
  test(`found and checked${name in BACKWARDS ? ' backwards' : ''}: ${name}`, { skip }, async () => {
    const { state, why, code } = await readingFor(vm(setup, read));
    assert.equal(state, 'checked', why.join('; '));
    if (name === LONG) return;
    // Nothing of how the program is read stays in it.
    assert.doesNotMatch(code, /stopped|unexplained|length/, code);
    assert.ok(code.split('\n').length <= 13, code);
  });

// out = (K.at(x) * 31 + 7) * 3 + 1. Which entry it is hangs on the sign, and `at` takes the whole part of a number.
const BY_INPUT = [1, 0, 2, 3, 31, 4, 3, 7, 5, 3, 3, 4, 3, 1, 5, 6, 0, 7];
const byInput = (x, table, take) => `(function (x) {
  const C = [${BY_INPUT}], S = [], R = [x], K = ${table};
  let p = 0, on = true;
  const H = [,
    () => { S.push(R[C[p++]]); },
    () => { S.push(${take}); },
    () => { S.push(C[p++]); },
    () => { const b = S.at(-1); S.pop(); S.push(Math.imul(S.pop(), b)); },
    () => { const b = S.at(-1); S.pop(); S.push(S.pop() + b | 0); },
    () => { R[C[p++]] = S.at(-1); },
    () => { on = false; },
  ];
  while (on) H[C[p++]]();
  return R[0];
})(${x})`;
const TABLES = {
  'a list that a handler fills': ['[]', '(K.length || K.push(11, 22, 33, 44, 55, 66), K.at(S.pop()))'],
  'a list': ['[11, 22, 33, 44, 55, 66]', 'K.at(S.pop())'],
  'a text': ["'abcdef'", 'K.at(S.pop()).charCodeAt(0)'],
};
for (const [name, [table, take]] of Object.entries(TABLES))
  for (const x of [2, -2])
    test(`an input that picks with at is never answered wrongly: ${name}, ${x}`, { skip }, async () => {
      const { state, why, choice } = await readingFor(byInput(x, table, take));
      assert.match(state, /^(fits|checked)$/, why.join('; '));
      assert.equal(choice.chosen.trial.differs, null);
    });
