// A program of a VM that is one loop without a branch, left by a return inside of an instruction. No opcode stands at
// two places and no jump has two targets, as in flattened code, but it goes back in its list again and again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (x, rounds) => `(function (x, n) {
  const code = [0, 7, 1, 85, 2, 3, 3, 0], r = [x]; let at = 0;
  while (true) switch (code[at++]) {
    case 0: r[0] = (r[0] + code[at++]) | 0; break;
    case 1: r[0] = r[0] ^ code[at++]; break;
    case 2: r[0] = Math.imul(r[0], code[at++]); if (--n < 0) return r[0]; break;
    case 3: at = code[at]; break;
  }
})(${x}, ${rounds})`;

test('a VM program that is a single loop is not called flattened code', { skip, todo: 'VM decompiler' }, async () => {
  const [records] = await traceOf(script(5, 30));
  const reading = readingOf(await chooseVm(records, resultOf));
  const why = JSON.stringify([reading.why, reading.candidates]);
  assert.doesNotMatch(why, /goes through a list once/);
  assert.notEqual(reading.state, 'none', why);
});
