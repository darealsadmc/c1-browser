// The key of a program moves on with numbers that stand in variables, `key = key * MUL + INC & 255`. No instruction
// writes them, so they looked like values from outside, and what was read with the key was no operand: a text of more
// than 32 letters in the program was not worked out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const LONG = 'a text in the program that has more letters than a loop is followed for';
const letters = (text) => [...text].map((c) => c.charCodeAt(0));
// s = text; h = x; do h = h * 31 + s.charCodeAt(n); while (--n); return h + s.length
const PLAIN = [1, LONG.length, ...letters(LONG), 2, 3, LONG.length + 3, 4];
const [MUL, INC, FIRST] = [77, 41, 179];
function masked() {
  let key = FIRST;
  const before = [];
  const code = PLAIN.map((v) => {
    before.push(key);
    const out = v ^ key;
    key = (key * MUL + INC) & 255;
    return out;
  });
  return { code, back: before[LONG.length + 2] };
}
const { code, back } = masked();
const vm =
  (constants, { mul = 'MUL', inc = 'INC', more = '', args = '' } = {}) =>
  (x, n) => `(function (x, n${args && ', a'}) {
  ${constants}
  var C = [${code}], p = 0, key = ${FIRST}, h = x, s = '', out;
  function next() { var v = C[p++] ^ key; key = key * ${mul} + ${inc} & 255; return v; }
  var H = [,
    function () { var size = next(), t = []; for (var i = 0; i < size; i++) t.push(String.fromCharCode(next())); s = t.join(''); },
    function () { h = Math.imul(h, 31) + s.charCodeAt(n) | 0; },
    function () { var to = next(); if (--n) { p = to - 1; key = ${back}; } },
    function () { out = h + s.length; },
  ];
  ${more}
  while (out === undefined) H[next()]();
  return out;
})(${x}, ${n}${args})`;
const answer = (x, n) => {
  let h = x;
  let k = n;
  do h = (Math.imul(h, 31) + LONG.charCodeAt(k)) | 0;
  while (--k);
  return h + LONG.length;
};
const read = async (script) => {
  const [records] = await traceOf(script);
  const choice = await chooseVm(records, resultOf);
  const { chosen } = choice;
  return { ...readingOf(choice), chosen, code: chosen && decompile(chosen.lifted, chosen.explained).code };
};

const FORMS = {
  'written in place': vm('', { mul: String(MUL), inc: String(INC) }),
  'in variables': vm(`var MUL = ${MUL}, INC = ${INC};`),
  'calculated from numbers': vm(`var MUL = 100 - 23, INC = (4 << 3) + 9;`),
  'out of a list of constants': vm(`var K = [5, ${MUL}, ${INC}], MUL = K[1], INC = K[2];`),
};
for (const [name, script] of Object.entries(FORMS))
  test(`a key that moves on with constants is worked out: ${name}`, { skip }, async () => {
    assert.equal((0, eval)(script(5, 4)), answer(5, 4));
    const { state, why, code: made } = await read(script(5, 4));
    assert.equal(state, 'checked', why.join('; '));
    const pushed = [...made.matchAll(/\.push\("(.)"\)/g)].map(([, letter]) => letter);
    assert.equal(pushed.join(''), LONG);
    assert.doesNotMatch(made, /key|\* 77/, 'the key is no part of the program');
  });

// A number that came in decides how the program reads: it holds for the recorded one only, so nothing may be said to
// be right for others.
test('a number from outside is no constant of the key', { skip }, async () => {
  const script = vm(`var MUL = a, INC = ${INC};`, { args: `, ${MUL}` });
  const { state, chosen } = await read(script(5, 4));
  assert.ok(chosen);
  const { params } = decompile(chosen.lifted, chosen.explained);
  assert.ok(state !== 'checked' || params.some(({ value }) => value === MUL), state);
});
