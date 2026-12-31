// How long a trace is decides nothing: a VM behind millions of steps of other work is found, lifted and tried like one
// that begins at once, also when it is only known by its calls.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { findDispatch } from '../src/lift.js';
import { mostReadText } from '../src/most-read.js';
import { resultOf } from '../src/run-script.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { TracedVm } from '../src/traced-vm.js';
import { bitVm } from './bit-vms.js';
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

// More than ten million bytes of steps. Once these were the ends of three different searches.
const WORK = 'let q = 0; for (let k = 0; k < 470000; k++) q = (q * 31 + k) | 0;\n';
test(
  'one that is only known by its calls is lifted and tried behind four million steps',
  { skip, timeout: 300000 },
  async () => {
    const [records] = await traceOf(WORK + bitVm('moved')([3, 7, 1, 9, 4, 12, 5, 8, 2]));
    assert.ok(stepsOf(records).length > 10e6);
    const choice = await chooseVm(records, resultOf);
    assert.equal(choice.chosen?.dispatch.kind, 'calls');
    assert.equal(readingOf(choice).state, 'checked', readingOf(choice).why.join('. '));
  },
);

test(
  'without a VM the whole trace is looked through, and the answer says when it was not',
  { skip, timeout: 60000 },
  async () => {
    const work = 'const a = []; for (let i = 0; i < 64; i++) a[i] = i * 7 & 255; let h = 0;';
    const [records] = await traceOf(`${work} for (let k = 0; k < 330000; k++) h = (h * 33 + a[k & 63] ^ k) | 0; h`);
    assert.equal(findDispatch(records), null);
    assert.match(mostReadText(records), /None of it was seen to pick code\.$/);
    assert.equal(findDispatch(records, { limits: { spent: 1e6 } }), null);
    assert.match(
      mostReadText(records),
      /None of it was seen to pick code, and not all was looked through\. Too much to follow, stopped at step \d+ of the/,
    );
  },
);

// 300,000 rounds that all count as instructions do not fit into the memory of a test, the 36 behind them do.
// Which place needs too much is said here and not left to the memory: both walk through the same trace, and what they
// keep of it fits or not by chance.
test('a place that needs too much does not keep the next one from being tried', { skip, timeout: 120000 }, async () => {
  const busy = `const kinds = [0, 1, 2, 1, 0, 2, 2, 1]; let n = 0;
    for (let k = 0; k < 20000; k++) switch (kinds[k & 7]) { case 0: n++; break; case 1: n += 2; break; case 2: n ^= k; }\n`;
  const [records] = await traceOf(busy + SCRIPT.split('\n').slice(1).join('\n'));
  let lifts = 0;
  const limits = {
    get seconds() {
      return lifts++ ? Infinity : 0;
    },
  };
  const { chosen, others } = await chooseVm(records, resultOf, undefined, limits);
  assert.equal(others[0].number, 1);
  const [why] = [...others[0].against, ...others[0].doubts]; // Against it if not even one instruction was lifted
  assert.match(why, /^Too much to follow, stopped at step \d+ of the trace, \d+ % of it: it takes more than 0 seconds/);
  assert.equal(chosen?.tried.verdict, 'same');
  assert.equal(chosen.number, 2);
});
