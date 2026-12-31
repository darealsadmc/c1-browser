// An interpreter that reads `arguments[n]` where n comes from what it was given. The recording shows one of them, and
// for another n it is another argument.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, read, runs, WITH_STACK } from './one-instruction.js';

const RECORDED = [[5, 12, 7, 30], 6, 11];
const OTHERS = [
  [[1, 2, 3], 2, 0],
  [[7, 40], 12, 5],
  [[8], 7, 9],
  [[4, 4, 1, 0, 2, 9], 0, 1],
];
// How many of the others the program can answer: it says so where the recording had another argument.
const FORMS = {
  'a number that is worked out': [2, 'r[t] = all[1 + (x[0] & 1)] + y;'],
  'a number that is chosen': [2, 'r[t] = all[x[0] % 2 ? 2 : 1] + y;'],
  'before and behind a write': [2, 'const n = all[1 + (x[0] & 1)]; b = 40; r[t] = n + all[2 - (x[0] & 1)];'],
  'in a loop': [4, 'let n = y; for (const v of [2, 1]) n += all[v]; r[t] = n;'],
  'a number of the program': [4, 'r[t] = all[1 + (c[p - 1] & 1)] + x.length;'],
  'one that is always the same': [4, 'r[t] = all[1] * 2 + x[0];'],
};
for (const [name, [least, body]] of Object.entries(FORMS))
  for (const [kind, scriptOf] of Object.entries(WITH_STACK))
    test(`one of the arguments by its number, ${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(body, 'const all = arguments;');
      const found = await read(source, RECORDED);
      assert.equal(found.state, 'checked', String(found.why));
      let right = 0;
      for (const inputs of [RECORDED, ...OTHERS])
        try {
          assert.equal(runs(found, inputs, RECORDED), answer(source, inputs), found.made.code);
          right++;
        } catch (e) {
          if (inputs === RECORDED || !/never went|never ran/.test(e.message)) throw e;
        }
      assert.ok(right > least, `${right} right`);
    });
