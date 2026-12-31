// #604: a list that holds an input and that no instruction changes. What a call makes of all its entries is another
// value for another input, and no constant of the program.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// What makes the list, and what an instruction does with it. 9 is an operand of that instruction.
const FORMS = {
  'join of a literal': ['[x, 5]', "a.join('+').length"],
  'join of one that push() filled': ['[]; a.push(5, x)', "a.join('+').length"],
  'join of one that is filled by its entries': ['[]; a[0] = x; a[1] = 5', "a.join('+').length"],
  'a list in it': ['[[x], 5]', "a.join('+').length"],
  'made by a function': ['make(x)', "a.join('+').length"],
  'a calculation with it': ['[x * 2, 5]', "a.join('+').length"],
  'indexOf an operand': ['[x, 5]', 'a.indexOf(c[p++]) + 2'],
  'includes an operand': ['[x, 5]', '(a.includes(c[p++]) ? 7 : 1)'],
};
const scriptOf = ([made, gives], x) => `(function (x) {
  const make = (v) => [v, 5];
  const c = [0, 12, 1, 2, 0, 12, 3, 1, 1, 2, 0, 12, 3], a = ${made};
  let p = 0, h = 0, k = 3;
  while (p < c.length)
    switch (c[p++]) {
      case 0: h = h * 3 + ${gives}; ${gives.includes('p++') ? '' : 'p++;'} break;
      case 1: k = k * 3 + 1; break;
      case 2: h = h * 7 + k; break;
      case 3: h += x; break;
    }
  return h;
})(${x})`;
async function codeOf(script) {
  const { chosen, others } = await chooseVm((await traceOf(script))[0], resultOf);
  const { dispatch } = chosen ?? others[0];
  const lifted = lift((await traceOf(script, dispatch.fetch))[0]);
  return decompile(lifted, explain(lifted));
}
const listOf = (form, x) =>
  vm.runInNewContext(`(x) => { const make = (v) => [v, 5]; const a = ${form[0]}; return a; }`)(x);
for (const [name, form] of Object.entries(FORMS))
  test(`${name} is asked again for another input`, { skip }, async () => {
    const { code, params } = await codeOf(scriptOf(form, 6));
    // A way that was never recorded ends the program there, and says so.
    const run = vm.runInNewContext(`(${code})`, { stopped: () => 'not recorded' });
    for (const x of [6, 12, 0, -3]) {
      const given = params.map(({ value }) => (value === 6 ? x : typeof value === 'object' ? listOf(form, x) : value));
      const [got, right] = [run(...given), vm.runInNewContext(scriptOf(form, x))];
      if (x === 12 && name.startsWith('includes')) assert.equal(got, 'not recorded');
      else assert.equal(got, right, `${x}\n${code}`);
    }
  });
test('what a call makes of a list of the code stays a constant', { skip }, async () => {
  const { code } = await codeOf(scriptOf(['[4, 5]', 'a.indexOf(c[p++]) + 2'], 6));
  assert.doesNotMatch(code, /indexOf/);
});
