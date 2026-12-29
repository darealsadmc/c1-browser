// `k++` makes a number of a text and `k + 1` joins it. Where an input can get into a variable that is counted up, the
// program has to say so, and nowhere else: the counters of the interpreter stay as short as they were.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = ({ before = 'let k = 0;', count, program = '10, 10' }, x) => `(function (x) {
  const c = [1, 7, 3, 1, 9, 2, ${program}, 12, 2, 5];
  let p = 0, h = 77; ${before}
  while (true) switch (c[p++]) {
    case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
    case 2: h = h ^ 3; break;
    case 3: h = h * 3 | 0; break;
    case 5: return h;
    case 10: ${count}; break;
    case 12: h = Math.imul(h, 31) + (k | 0) | 0; break;
  }
})(${x})`;
const LATER = '10, 1, 10, 0'; // First the input, then one more
const CASES = {
  'an entry of a list': [{ count: 'if (c[p++]) k = x[1]; else k++', program: LATER }, '[5, 1]'],
  'an entry of a list in a list': [{ count: 'if (c[p++]) k = x[1][0]; else k++', program: LATER }, '[5, [1]]'],
  'the input itself': [{ count: 'if (c[p++]) k = x; else k++', program: LATER }, '1'],
  'from the beginning': [{ before: 'let k = x;', count: 'k++' }, '1'],
  'counted first': [{ before: 'let k = x;', count: '++k' }, '1'],
  'in a function around it': [{ before: 'let k = x; const up = () => k++;', count: 'up()' }, '1'],
};
const read = async (source) => {
  const [records] = await traceOf(source);
  const choice = await chooseVm(records, resultOf);
  assert.match(readingOf(choice).state, /^(checked|fits)$/);
  return decompile(choice.chosen.lifted, choice.chosen.explained);
};
const run = (source) => (0, eval)(source); // Our own code, see above

for (const [name, [vm, input]] of Object.entries(CASES))
  test(`a variable that is counted up can hold a text: ${name}`, { skip }, async () => {
    const { code, params } = await read(script(vm, input));
    for (const one of ['1', '7', "'1'", "'a'", "''", 'true', 'null', '-0.5']) {
      const x = run(`(${one})`);
      const given = params.map(({ value }) => (value === 1 ? x : value?.what === 'Array' ? [x] : value));
      const expected = run(script(vm, input.replace('1', one)));
      assert.equal(run(`(${code})`)(...given), expected, `with ${one}\n${code}`);
    }
  });

test('a counter of the interpreter is only added to', { skip }, async () => {
  const { code } = await read(script({ count: 'k++' }, '1'));
  assert.doesNotMatch(code, /\+v|\+\(/, code);
});
