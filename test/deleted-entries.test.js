// `delete` changes an object as a write does, and what is read later depends on it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = ({ object, handler }, x) => `(function (x) {
  const c = [1, 7, 3, 1, 9, 2, 8, 10, 8, 3, 5], o = ${object};
  let p = 0, h = 77;
  while (true) switch (c[p++]) {
    case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
    case 2: h = h ^ 3; break;
    case 3: h = h * 3 | 0; break;
    case 5: return h;
    case 8: h = Math.imul(h, 31) + (o[1] | 0) * 3 + (o[2] | 0) | 0; break;
    case 10: ${handler}; break;
  }
})(${x})`;
const LIST = '[4, 8, 15, 16]';
const CASES = {
  'of a list': { object: LIST, handler: 'delete o[x[1]]' },
  'of an object': { object: '{ 1: 5, 2: 6, 3: 7 }', handler: 'delete o[x[1]]' },
  'and its answer is used': { object: LIST, handler: 'h += delete o[x[1]] ? 5 : 6' },
  'and written again': { object: LIST, handler: 'delete o[x[1]]; o[2] = 9' },
};
const run = (source) => (0, eval)(source); // Our own code, see above

for (const [name, vm] of Object.entries(CASES))
  test(`an entry that the input names is deleted: ${name}`, { skip }, async () => {
    const [records] = await traceOf(script(vm, '[5, 3]'));
    const choice = await chooseVm(records, resultOf);
    assert.match(readingOf(choice).state, /^(checked|fits)$/);
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    assert.match(code, /delete /);
    for (const key of [0, 1, 2, 3, 7]) {
      const given = params.map(({ value }) => {
        if (value === 3) return key;
        return value?.what ? run(`(${vm.object})`) : value;
      });
      assert.equal(run(`(${code})`)(...given), run(script(vm, `[5, ${key}]`)), `with ${key}\n${code}`);
    }
  });
