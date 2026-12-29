// The memory of a function of the program begins with the number of the call, which was the same as an argument in each
// recorded one. That it is the argument is a guess, and the program says so (259).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// r3 = f(2, 3), r4 = f(3, 2), return r3 * r4 + r0. The function at 13 is r0 = r0 * r1, return r0 * 7 + r1 + r2.
const PROGRAM = [1, 3, 2, 3, 1, 4, 3, 2, 2, 3, 4, 3, 3, 2, 0, 1, 4, 0, 1, 0];
const script = (third) => `(function (x) {
  const c = [${PROGRAM}];
  let calls = 0;
  function run(p, a, b) {
    const r = [a, b, ${third}];
    while (true) switch (c[p++]) {
      case 1: { const to = c[p++]; r[to] = run(13, c[p++], c[p++]); break; }
      case 2: { const a = c[p++], b = c[p++]; r[a] = r[a] * r[b] | 0; break; }
      case 3: return r[c[p++]] + r[0] | 0;
      case 4: { const a = c[p++], b = c[p++], k = c[p++]; return (r[a] * 7 + r[b] + r[2] | 0) + k; }
    }
  }
  return run(0, x, 1);
})(9)`;
const CASES = {
  'the number of the call': ['++calls', /^assumed$/],
  'a number that hangs on the number of the call': ['(calls += 2) >> 1', /^assumed$/],
  'an entry of a list that a counter names': ['[9, 2, 3][++calls - 1]', /^assumed$/],
  'the first argument itself': ['a', /^checked$/],
  'what is calculated from the first argument': ['a * 1', /^checked$/],
};
for (const [name, [third, state]] of Object.entries(CASES))
  test(`a memory that begins with ${name}`, { skip }, async () => {
    const [records] = await traceOf(script(third));
    const reading = readingOf(await chooseVm(records, resultOf));
    assert.match(reading.state, state, JSON.stringify(reading));
    const isNamed = (reading.assumed ?? []).some((one) => one.includes('being what it was called with'));
    assert.equal(isNamed, !third.startsWith('a'), JSON.stringify(reading));
  });
