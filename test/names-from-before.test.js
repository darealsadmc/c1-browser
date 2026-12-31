// Variables that code made with eval looks up by name, where nobody was seen writing them: another script did, and that
// one is not in the trace. The first read says what they hold.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// The library of the VM: what its handlers use by name. `make` has the eval, so V8 looks every name up.
const LIBRARY = `var make = (function () {
  const add = (a, b) => (a + b) | 0, table = [3, 1, 4, 1, 5], key = 9;
  let used = 0;
  return function (text) { return eval('0,function (r, a, b) { ' + text + ' }'); };
})();`;
// r1 = 7; r0 = f(r0, r1), nine times; return r0
const CODE = [1, 1, 7, ...Array(9).fill([2, 0, 1]).flat(), 3, 0, 0];
const machine = (does) => (x) => `(function (x) {
  const c = [${CODE}], r = [x, 0], H = [, make('r[a] = b;'), make(${JSON.stringify(does)}), make('return r[a];')];
  for (let p = 0; ; p += 3) {
    const v = H[c[p]](r, c[p + 1], c[p + 2]);
    if (v !== undefined) return v;
  }
})(${x})`;
const FORMS = {
  'a function': 'r[a] = add(r[a], r[b]);',
  'a list of constants': 'r[a] = r[a] * table[r[b] - 5] + table[1] | 0;',
  'a number': 'r[a] = (r[a] ^ key) + r[b];',
  'a function and a number': 'r[a] = add(r[a] ^ key, table[2]);',
  'a variable that is written too': 'used = used + r[a] | 0; r[a] = used ^ r[b];',
  'one that is asked for its type': 'r[a] = r[a] + (typeof add === "function" ? r[b] : 0);',
};
for (const [name, does] of Object.entries(FORMS))
  test(`a name from a script that is not in the trace: ${name}`, { skip }, async () => {
    const make = machine(does);
    const [records] = await traceOf(make(6), undefined, undefined, undefined, { before: LIBRARY });
    const { chosen, ...rest } = await chooseVm(records, resultOf);
    assert.ok(chosen, 'the VM is found');
    const { explained, lifted } = chosen;
    assert.equal(explained.score.explained, explained.score.opcodes, JSON.stringify(explained.score));
    const formulas = [...explained.opcodes.values()].flatMap((o) => [...o.blocks.values()].flat());
    assert.doesNotMatch(JSON.stringify(formulas.map((w) => [w.conditions, w.effects, w.calls])), /"given"/);
    const { code } = decompile(lifted, explained);
    assert.doesNotMatch(code, /unexplained/, readingOf({ chosen, ...rest }).why?.join('; '));
  });
