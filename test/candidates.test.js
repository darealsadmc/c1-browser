// The choice of the dispatcher: a loop beside the real program must not be shown as the program.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { decoys } from '../bench/decoys.js';
import { no, yes } from '../bench/lookalikes.js';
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

test('small VMs are checked, and code that looks like one is not', { skip }, async () => {
  for (const [name, source] of Object.entries(yes))
    assert.equal((await readingFrom(source(INPUT))).reading.state, 'checked', name);
  // `asset` runs through a list that is built into the script, and its program does give the result.
  for (const [name, source] of Object.entries(no).filter(([n]) => n !== 'asset')) {
    const { reading } = await readingFrom(source(INPUT));
    assert.equal(reading.state, 'none', `${name}: ${JSON.stringify(reading)}`);
  }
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
