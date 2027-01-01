// Whether the code around a VM sends what the VM gave it. Symbol.for() stands for a way out, as in test/taint.test.js,
// because the V8 test program has none of a browser's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lift } from '../src/lift.js';
import { purposeOf } from '../src/purpose.js';
import { sentByCaller } from '../src/sent-by-caller.js';
import { run, skip } from './hook.js';
import { NUMBER, other, sending, vm } from './sending-programs.js';

const traced = async (source) => {
  const { records } = (await run(source, true, null, ['--steps'])).recording;
  return { lifted: lift(records), records };
};
const SENT = [{ to: 'Symbol.for', argument: 0, path: [], isSure: true }];

for (const [name, source] of Object.entries(sending)) {
  test(`the caller sends it: ${name}`, { skip }, async () => {
    const { lifted, records } = await traced(source);
    const found = sentByCaller(lifted, records, { leaves: /^Symbol\.for$/ });
    assert.deepEqual(found, { sent: SENT, kept: [] });
    const { reasons } = purposeOf(lifted, [], () => found);
    assert.ok(reasons.includes('the program itself sent nothing, the code around it sent what it gave'));
  });
}

for (const [name, source] of Object.entries(other)) {
  test(`the caller sends something else: ${name}`, { skip }, async () => {
    const { lifted, records } = await traced(source);
    assert.deepEqual(sentByCaller(lifted, records, { leaves: /^Symbol\.for$/ }), { sent: [], kept: [] });
  });
}

test('what the VM hands to the browser itself is not its caller', { skip }, async () => {
  const { lifted, records } = await traced(vm(NUMBER.replace('return h', "Symbol.for('v' + h); return 0")));
  assert.deepEqual(sentByCaller(lifted, records, { leaves: /^Symbol\.for$/ }), { sent: [], kept: [] });
});

test('a walk that had to stop says so', { skip }, async () => {
  const { lifted, records } = await traced(sending['a number']);
  const found = sentByCaller(lifted, records, { leaves: /^Symbol\.for$/, limits: { seconds: 0 } });
  assert.match(found.ended, /^Too much to follow/);
  const { reasons } = purposeOf(lifted, [], () => found);
  assert.ok(reasons.some((r) => r.endsWith('was not followed to the end')));
});
