// The quick check of a trace against src/shadow.js, which works every step out one by one: both have to see the same
// steps, compare the same values and find none that differs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { functionVms } from '../bench/function-vms.js';
import { yes } from '../bench/lookalikes.js';
import { generate } from '../bench/vm.js';
import { Shadow, stepsOf } from '../src/shadow.js';
import { StepCheck } from '../src/step-check.js';
import { run, skip } from './hook.js';

const INPUT = [9, 14, 3, 27];
const programs = Object.fromEntries(Object.entries(yes).map(([name, make]) => [name, make(INPUT)]));
for (const dispatch of ['table', 'switch', 'jump'])
  programs[dispatch] = `${generate({ seed: 7, dispatch, worker: false }).script};solve([102,114,49])`;
for (const [name, { source, seen }] of Object.entries(functionVms)) programs[name] = source(seen);
// Errors, getters, generators, callbacks, long texts and jumps in all directions.
programs.mixed = `
  let out = 0;
  const box = { get now() { return ++out; }, set now(v) { out = v; }, valueOf() { return 7; } };
  function* count(n) { let sum = 0; for (let i = 0; i < n; i++) sum += yield i * 2; return sum; }
  function risky(n) {
    try { if (n % 3 === 0) throw new Error('x' + n); return null.x; }
    catch (e) { return e.message.length; }
    finally { out++; }
  }
  for (let i = 0; i < 30; i++) {
    out += risky(i) + box.now + box * 2;
    box.now = out % 1000;
    const g = count(3);
    let r = g.next();
    while (!r.done) r = g.next(r.value + 1);
    out += r.value;
    [3, 1, 2].sort((a, b) => a - b).forEach((n) => { out ^= n << (i & 7); });
    for (const key in { a: 1, b: 2 }) out += key.charCodeAt(0);
    const { a = 5, ...rest } = { b: i, c: -i };
    out += a + rest.b;
    out += 'x'.repeat(1500 + (i % 2)).length + JSON.stringify({ toJSON() { return i; } }).length;
    out = (out * 1.5) | 0;
    out += -0 === 0 ? 1 : 2;
    out += NaN ? 1 : 0;
    switch (i % 5) { case 0: out++; break; case 1: out--; case 2: out ^= 1; break; default: out += typeof out === 'number'; }
  }
  out`;

const recordsOf = async (source, option) => (await run(source, true, null, [option])).recording.records;

for (const [name, source] of Object.entries(programs))
  for (const option of ['--steps', '--steps=all'])
    test(`the quick check sees what Shadow sees: ${name}, ${option}`, { skip }, async () => {
      const records = await recordsOf(source, option);
      const bytes = stepsOf(records);
      assert.ok(bytes.length > 1000);
      const slow = new Shadow(records).run(bytes);
      const quick = new StepCheck(records, bytes).run().end();
      assert.deepEqual([quick.steps, quick.odd, slow.odd], [slow.steps, 0, 0]);
      assert.equal(quick.compared, slow.compared);
      const inWays = quick.ways.reduce((sum, { count, steps }) => sum + count * steps, 0);
      assert.equal(inWays, quick.steps, 'every step is in a stretch, and equal ways are equally long');
    });

test('a value that does not follow from the code is noticed', { skip }, async () => {
  const records = await recordsOf(programs.mixed, '--steps=all');
  const swapped = records.map((r) =>
    r.kind === 'FunctionCode'
      ? { ...r, fields: { ...r.fields, value: r.fields.value.toString().replaceAll('"BitwiseXor"', '"BitwiseOr"') } }
      : r,
  );
  assert.ok(new StepCheck(swapped).run().end().odd > 0);
});

test('a trace with a missing function or a piece cut out goes on behind the hole', { skip }, async () => {
  const records = await recordsOf(programs.table, '--steps=all');
  const bytes = stepsOf(records);
  const whole = new StepCheck(records, bytes).run().end();
  const middle = bytes.length >> 1;
  const cut = Buffer.concat([bytes.subarray(0, middle), bytes.subarray(middle + 1001)]);
  assert.throws(() => {
    const strict = new StepCheck(records, cut).run().end();
    assert.equal(strict.odd, 0);
  });
  const rest = new StepCheck(records, cut).run(cut.length, { goesOn: true }).end();
  assert.ok(rest.holes.length > 0 && rest.steps > whole.steps / 2, `${rest.steps} of ${whole.steps}`);

  const { ways } = whole;
  const [{ code: missing }] = [...ways].sort((a, b) => a.count * a.steps - b.count * b.steps);
  const without = records.filter((r) => r.kind !== 'FunctionCode' || r.fields.object !== missing);
  const left = new StepCheck(without, bytes).run(bytes.length, { goesOn: true }).end();
  assert.ok(left.holes.length > 0 && left.steps > 0 && left.odd === 0, `${left.steps} of ${whole.steps}`);
});
