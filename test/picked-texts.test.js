// VMs whose handlers are texts: the number of an instruction picks a text, which becomes code right there. No list of
// functions tells which handler it is, and the function can get another name each time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// x = (x + 7) * 31 | 0, five times.
const PROGRAM = [1, 0, 2, 7, 3, 2, 31, 4, 5, 0, 6, 0, 7];
const BODIES = {
  1: 'S.push(R[C[p++]])',
  2: 'S.push(C[p++])',
  3: 'S.push(S.pop() + S.pop() | 0)',
  4: 'S.push(Math.imul(S.pop(), S.pop()))',
  5: 'R[C[p++]] = S.pop()',
  6: 'if (--n) p = C[p]; else p++',
  7: 'out = R[0]',
};
const vm = (loop, bodies = BODIES) => (x) => `(function (x) {
  var C = [${PROGRAM}], B = ${JSON.stringify(bodies)}, S = [], R = [x], G = {}, H = {}, p = 0, n = 5, k = 0, op, out;
  while (out === undefined) { ${loop} }
  return out;
})(${x})`;
const LISTED = Object.fromEntries(Object.entries(BODIES).map(([op, body]) => [op, { run: body }]));

const FORMS = {
  'eval of the text': vm('eval(B[C[p++]]);'),
  'the text in a variable': vm('op = B[C[p++]]; eval(op);'),
  'text around it': vm('eval("(function () { " + B[C[p++]] + " })")();'),
  'a counted name in an object': vm(
    'op = C[p++]; k++; eval("G.a" + k + " = function () { " + B[op] + " }"); G["a" + k]();',
  ),
  'declared and called by its name': vm(
    'op = C[p++]; k++; eval("function a" + k + "() { " + B[op] + " }"); eval("a" + k + "()");',
  ),
  'the text in an object of its own': vm('eval(B[C[p++]].run);', LISTED),
};
for (const [name, script] of Object.entries(FORMS))
  test(`a handler whose text a number picks is found: ${name}`, { skip }, async () => {
    const [records] = await traceOf(script(3));
    const choice = await chooseVm(records, resultOf);
    const { state, why } = readingOf(choice);
    assert.equal(state, 'checked', why.join('; '));
    const { opcodes, explained } = choice.chosen.explained.score;
    assert.deepEqual([opcodes, explained], [7, 7]);
  });

// Made right before it is taken out of the table: both see each instruction, and the table is the one to name.
test('a table of handlers goes before the texts that they are made from', { skip }, async () => {
  const [records] = await traceOf(vm('op = C[p++]; H[op] = eval("(function () { " + B[op] + " })"); H[op]();')(3));
  const { chosen } = await chooseVm(records, resultOf);
  assert.match(chosen.dispatch.site, /^table:/);
});

// Texts out of a list that become code without a program behind them.
test('a page that runs its parts in turn is not taken for a VM', { skip }, async () => {
  const parts = Array.from({ length: 9 }, (_, n) => `sum = sum * ${n + 2} + ${n}`);
  const script = `(function () { var sum = 1, T = ${JSON.stringify(parts)};
    for (var n = 0; n < T.length; n++) eval(T[n]); return sum; })()`;
  const [records] = await traceOf(script);
  const { chosen } = await chooseVm(records, resultOf);
  assert.equal(chosen, null);
});
