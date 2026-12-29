// The search for the place that picks the code of a VM reads the first three million steps. A VM that begins behind
// them is not found, and then the answer has to say that not everything was read.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { TracedVm } from '../src/traced-vm.js';
import { skip } from './hook.js';

const SCRIPT = `let q = 0; for (let k = 0; k < 450000; k++) q = (q * 31 + k) | 0;
(function (x) {
  const code = [0, 3, 1, 5, 2, 7, 3, 9, 0], stack = [x]; let at = 0, turns = 0;
  while (true) switch (code[at++]) {
    case 0: stack.push(stack.pop() + code[at++]); break;
    case 1: stack.push(stack.pop() * code[at++]); break;
    case 2: stack.push(stack.pop() ^ code[at++]); break;
    case 3: if (++turns === code[at++]) return stack.pop(); at = 0; break;
  }
})(5);`;

test('a VM that begins behind three million steps is found', { skip, timeout: 120000 }, async () => {
  const [records] = await traceOf(SCRIPT);
  const { reading, lifted } = new TracedVm(records);
  assert.ok(lifted.steps.length > 0, String(reading));
});
