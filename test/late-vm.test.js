// How long a trace is decides nothing: a VM behind millions of steps of other work is found, lifted and tried like one
// that begins at once, also when it is only known by its calls.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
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
    const found = await vmOf(records, { runScript: null });
    assert.ok(found.about?.score.steps > 0, found.reading.why.join('; '));
  });

// More than ten million bytes of steps. Once these were the ends of three different searches.
const WORK = 'let q = 0; for (let k = 0; k < 470000; k++) q = (q * 31 + k) | 0;\n';
test(
  'one that is only known by its calls is lifted and tried behind four million steps',
  { skip, timeout: 300000 },
  async () => {
    const [records] = await traceOf(WORK + bitVm('moved')([3, 7, 1, 9, 4, 12, 5, 8, 2]));
    assert.ok(stepsOf(records).length > 10e6);
    const vm = await vmOf(records);
    assert.equal(vm.about?.dispatch.kind, 'calls');
    assert.equal(vm.reading.state, 'checked', vm.reading.why.join('. '));
  },
);

test(
  'without a VM the whole trace is looked through, and the answer says when it was not',
  { skip, timeout: 60000 },
  async () => {
    const work = 'const a = []; for (let i = 0; i < 64; i++) a[i] = i * 7 & 255; let h = 0;';
    const [records] = await traceOf(`${work} for (let k = 0; k < 330000; k++) h = (h * 33 + a[k & 63] ^ k) | 0; h`);
    const whole = await vmOf(records);
    assert.ok(whole.isNone);
    assert.match(whole.reading.why[0], /None of it was seen to pick code$/);
    const part = await vmOf(records, { megabytes: 1 });
    assert.ok(part.isNone);
    assert.match(
      part.reading.why[0],
      /None of it was seen to pick code, and not all was looked through\. Too much to follow, stopped at step \d+ of the/,
    );
  },
);

// The 40,000 instructions of the first place do not fit into 62 MB, and into 64 only if nothing else is kept. The 36 of
// the other one need hardly more than the walk through the trace.
test('a place that needs too much does not keep the next one from being tried', { skip, timeout: 120000 }, async () => {
  const busy = `const kinds = [0, 1, 2, 1, 0, 2, 2, 1]; let n = 0;
    for (let k = 0; k < 40000; k++) switch (kinds[k & 7]) { case 0: n++; break; case 1: n += 2; break; case 2: n ^= k; }\n`;
  const [records] = await traceOf(busy + SCRIPT.split('\n').slice(1).join('\n'));
  for (const megabytes of [62, 64]) {
    const { reading, about } = await vmOf([...records], { megabytes });
    assert.equal(about.dispatch.number, 2, `${megabytes} MB`);
    assert.match(reading.state, /^(checked|fits)$/);
    if (megabytes === 64) continue;
    const { dropped } = reading.candidates.find((one) => one.number === 1);
    assert.match(
      dropped,
      /^Too much to follow, stopped at step \d+ of the trace, \d+ % of it: it needs more than 62 MB/,
    );
  }
});
