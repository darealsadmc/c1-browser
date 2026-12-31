import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { answer, generate, referenceTrace, stage2Input } from '../bench/vm.js';

const input = [...Buffer.from('fr|1798484265288|0.123|41.5')];
const run = (script) =>
  vm.runInNewContext(`${script};solve(${JSON.stringify(input)})`, { Uint8Array, Uint32Array, Math, Reflect, Promise });

test('page VM, reference tracer and plain formula all agree', async () => {
  for (const seed of [1, 2, 3, 77, 4096])
    for (const hideFetch of [false, true]) {
      const { script, truth } = generate({ seed, hideFetch, worker: false }),
        want = answer(input);
      assert.equal(await run(script), want);
      const one = referenceTrace(truth.stages[0], truth, input),
        two = referenceTrace(truth.stages[1], truth, stage2Input(one.out));
      assert.equal(two.out, want);
      assert.equal(one.steps.filter((s) => s.op === 'INPUT').length, input.length);
    }
});
test('each seed looks different, and the last code is unreadable until it runs', () => {
  const a = generate({ seed: 1 }).truth,
    b = generate({ seed: 2 }).truth;
  assert.notDeepEqual(a.opcodes, b.opcodes);
  assert.deepEqual(generate({ seed: 1 }).truth, a);
  const {
    bytes,
    unlocked,
    fresh: [from, to],
  } = a.stages[1];
  assert.ok(to - from > 15);
  for (let i = from; i < to; i++) assert.notEqual(bytes[i], unlocked[i]);
  assert.deepEqual(bytes.slice(0, from), unlocked.slice(0, from));
});
