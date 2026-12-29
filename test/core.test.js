// The Rust core gives the same index of a trace as src/step-check.js, in every number.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { StepCheck } from '../src/step-check.js';
import { traceOf } from '../src/step-traces.js';
import { indexOf, skip as noCore } from './core.js';
import { skip as noHook } from './hook.js';

const skip = noCore || noHook;
const fromJavaScript = (records) => {
  const check = new StepCheck(records).run().end();
  const { steps, bytecodes, compared, decided, odd, stretches } = check;
  const lists = ['way', 'position', 'caller', 'site'].map((name) => [name, [...check[name].slice(0, stretches)]]);
  const ways = check.ways.map(({ code, first, count, offsets }) => ({ code, first, count, offsets }));
  return { steps, bytecodes, compared, decided, odd, ...Object.fromEntries(lists), ways };
};

for (const name of ['plain/fnv1a', 'functions/stack', 'merged/sort', 'hard/3', 'random-8/1', 'virtualizer/fnv'])
  test(`the core gives the same index: ${name}`, { skip }, async () => {
    const { script, seen } = caseNamed(name);
    const [records] = await traceOf(script(seen));
    const { unknown, ...index } = indexOf(records).index;
    assert.equal(unknown, 0);
    assert.deepEqual(index, fromJavaScript(records));
  });

test('the core says that a trace ends too early and does not fail otherwise', { skip }, async () => {
  const { script, seen } = caseNamed('plain/fnv1a');
  const [records] = await traceOf(script(seen));
  assert.throws(() => indexOf(records, Buffer.of(128)), /the trace ends inside of a number/);
  assert.throws(() => indexOf(records, Buffer.of(0)), /A step outside any function/);
});
