// A loop that picks code by a number from a list looks like a dispatcher, and can run far more often than the VM behind
// it. Its program does not come to an end with what was recorded, so the other places have to be tried as well.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const VM = `(function (x) {
  const c = [0, 7, 1, 3, 2, 29, 0, 5, 3, 2, 2, 11, 1, 9, 4], r = [x];
  let p = 0;
  while (true) switch (c[p++]) {
    case 0: r[0] = r[0] + c[p++] | 0; break;
    case 1: r[0] = r[0] ^ c[p++]; break;
    case 2: r[0] = Math.imul(r[0], c[p++]); break;
    case 3: r[0] = r[0] >>> c[p++]; break;
    case 4: return r[0];
  }
})(5)`;
const LOOP = `const kinds = [0, 1, 2, 1, 0, 2, 2, 1]; let n = 0;
for (let k = 0; k < 300; k++) switch (kinds[k & 7]) {
  case 0: n++; break;
  case 1: n += 2; break;
  case 2: n ^= k; break;
}`;
const WAYS = { 'before it': `${LOOP}\n${VM}`, 'behind it': `const got = ${VM};\n${LOOP}\ngot` };
for (const [name, script] of Object.entries(WAYS))
  test(`the VM is found with such a loop ${name}`, { skip }, async () => {
    const choice = await chooseVm((await traceOf(script))[0], resultOf);
    const { state, why } = readingOf(choice);
    assert.equal(state, 'checked', why.join('; '));
    assert.equal(choice.chosen.lifted.steps.length, 8);
    assert.ok(
      choice.others.some(({ dispatch }) => dispatch.count >= 300),
      'the loop was tried as well',
    );
  });
