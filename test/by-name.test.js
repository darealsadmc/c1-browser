// Handlers made with direct eval write the variables of their VM by name, and the trace does not say which one that is.
// V8 looks them up by name because `make` has the eval: it could have added variables of its own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// r0 = 1; do { r0 = r0 * 3 ^ r1; r1 = r1 - 1 } while (r1); return r0 + 7
const PROGRAM = [1, 0, 1, 2, 0, 1, 3, 1, 1, 4, 1, 3, 5, 0, 7];
const DOES = {
  1: 'r[C[p + 1]] = C[p + 2]; p = p + 3;',
  2: 'r[C[p + 1]] = r[C[p + 1]] * 3 ^ r[C[p + 2]]; p = p + 3;',
  3: 'r[C[p + 1]] = r[C[p + 1]] - C[p + 2]; p = p + 3;',
  4: 'if (r[C[p + 1]]) p = C[p + 2]; else p = p + 3;',
  5: 'out = r[C[p + 1]] + C[p + 2]; p = -1;',
};
const answer = (n) => {
  let r = 1;
  do r = (r * 3) ^ n;
  while (--n);
  return r + 7;
};
const LOOPS = {
  'a table': 'H[C[p]]();',
  'comparisons, behind one of the address': 'const o = C[p]; if (o === 1) H[1](); else if (o === 2) H[2](); else if (o === 3) H[3](); else if (o === 4) H[4](); else H[5]();', // prettier-ignore
};
const script = (loop, input) => `(function machine(C, r) {
  let p = 0, out;
  const H = [], T = ${JSON.stringify(DOES)};
  const make = function (o) { H[o] = eval('0,function () { ' + T[o] + ' }'); };
  for (const o in T) make(o);
  while (p >= 0) { ${loop} }
  return out;
})([${PROGRAM}], [0, ${input}])`;

for (const [name, loop] of Object.entries(LOOPS)) {
  test(`variables written by name are followed: ${name}`, { skip }, async () => {
    const [records] = await traceOf(script(loop, 6));
    const { chosen } = await chooseVm(records, resultOf);
    assert.ok(chosen);
    assert.equal(chosen.tried.verdict, 'same');
    assert.equal(chosen.lifted.steps[0].pc, 0);
    assert.equal(chosen.lifted.steps.length, 1 + 6 * 3 + 1);
    const { code, params } = decompile(chosen.lifted, chosen.explained);
    const at = params.findIndex(({ value }) => value === 6);
    assert.ok(at >= 0, code);
    // Not what the recording gave: every other input has to come out right as well.
    const program = new Function('stopped', `return ${code}`)(() => assert.fail(code));
    const run = (n) => program(...params.map(({ value }, k) => (k === at ? n : value)));
    for (const n of [6, 1, 2, 9]) assert.equal(run(n), answer(n));
  });
}
