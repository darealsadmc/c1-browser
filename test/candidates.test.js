// The choice of the dispatcher: a loop beside the real program must not be shown as the program.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { decoys } from '../bench/decoys.js';
import { programs } from '../bench/programs.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const INPUT = [9, 14, 3, 27, 8, 1, 30, 22, 5];
const readingFrom = async (source, runScript = resultOf) => {
  const [records] = await traceOf(source);
  const choice = await chooseVm(records, runScript);
  return { ...choice, reading: readingOf(choice) };
};
const vm = (options) => compile(programs.fnv1a.code, options).source(INPUT);

test('a program that gives the recorded result is called checked', { skip }, async () => {
  for (const options of [{}, { inText: true }, { merged: true }]) {
    const { reading } = await readingFrom(vm(options));
    assert.equal(reading.state, 'checked', `${JSON.stringify(options)}: ${reading.why}`);
  }
});

test('without a place to run it, the program is called open and not checked', { skip }, async () => {
  const { reading, chosen } = await readingFrom(vm({}), null);
  assert.ok(chosen);
  assert.equal(reading.state, 'open');
  assert.match(reading.why.join(' '), /not run here/);
});

for (const [name, source] of Object.entries(decoys)) {
  test(`a loop beside the program is not taken for it: ${name}`, { skip }, async () => {
    const { reading } = await readingFrom(source(INPUT));
    assert.equal(reading.state, 'none', JSON.stringify(reading));
    assert.ok(reading.candidates.every((c) => c.dropped));
  });
  test(`a VM is still found beside such a loop: ${name}`, { skip }, async () => {
    const both = `${source(INPUT)};\n${vm({})}`;
    const { reading, chosen } = await readingFrom(both);
    assert.equal(reading.state, 'checked', JSON.stringify(reading));
    assert.equal(chosen.lifted.runs[0].gave, (await readingFrom(vm({}))).chosen.lifted.runs[0].gave);
  });
}
