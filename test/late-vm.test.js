// The search for the place that picks the code of a VM reads the first three million steps, and behind them only the
// beginnings of code that is new. A VM that begins late is found, also in a function that ran before.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDispatch } from '../src/lift.js';
import { mostReadText } from '../src/most-read.js';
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

// The same in one function, whose loop ran long before.
const INSIDE = SCRIPT.replace(
  /^let q[^\n]*\n\(function \(x\) \{/,
  (start) => `(function (x) { ${start.split('\n')[0]}`,
);

for (const [name, script] of Object.entries({ 'function of its own': SCRIPT, 'function that ran before': INSIDE }))
  test(`a VM that begins behind three million steps is found: ${name}`, { skip, timeout: 120000 }, async () => {
    const [records] = await traceOf(script);
    const { reading, lifted } = new TracedVm(records);
    assert.ok(lifted.steps.length > 0, String(reading));
  });

test(
  'without a VM only new code is read behind the first steps, and the answer says so',
  { skip, timeout: 60000 },
  async () => {
    const work = 'const a = []; for (let i = 0; i < 64; i++) a[i] = i * 7 & 255; let h = 0;';
    const [records] = await traceOf(`${work} for (let k = 0; k < 330000; k++) h = (h * 33 + a[k & 63] ^ k) | 0; h`);
    assert.equal(findDispatch(records), null);
    assert.match(
      mostReadText(records),
      /in the first 3 million steps\. Of the other \d+ million none ran code that was new/,
    );
  },
);
