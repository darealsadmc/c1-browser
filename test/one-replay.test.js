// A replay takes seconds, so a second one, for a copy of the program of a VM, is only made where somebody needs it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { searchSender } from '../src/payload-verbs.js';
import { vmOpener } from '../src/vm-recording.js';
import { skip } from './hook.js';

// Scripts 1 to 3, of which the third hands it out. `second`: what the trace with the program says.
function tracesOf(second) {
  const asked = [];
  const records = async (name, { once }) => {
    const number = Number(name.split(':')[1]);
    asked.push(`${number}${once ? '' : ' with program'}`);
    return { records: once ? [number] : (second ?? [number]), threads: 1, notes: [] };
  };
  return { traces: { records }, asked };
}
const scripts = [1, 2, 3].map((number) => ({ number }));
const look = ([number]) => (number >= 3 ? { handed: { text: `from ${number}` } } : { others: [] });
const one = [3];
const sameRecords = () => {
  const { traces, asked } = tracesOf();
  return { asked, traces: { records: async (...how) => ({ ...(await traces.records(...how)), records: how[0] === 'r:3' ? one : [0] }) } };
}; // prettier-ignore

test('only the script that handed it out is traced with its program', async () => {
  const { traces, asked } = tracesOf([4]);
  const found = await searchSender(traces, 'r', scripts, look, { program: true });
  assert.deepEqual(asked, ['1', '2', '3', '3 with program']);
  assert.equal(found.handed.text, 'from 4', 'steps are counted in the trace the VM is read from');
  assert.equal(found.hasProgram, true);
});

test('nothing is traced twice for somebody who needs no program', async () => {
  const { traces, asked } = tracesOf([4]);
  const found = await searchSender(traces, 'r', scripts, look);
  assert.deepEqual(asked, ['1', '2', '3']);
  assert.equal(found.handed.text, 'from 3');
});

test('a second run that hands out something else does not hide the first, but its VM is not used', async () => {
  const { traces } = tracesOf([2]);
  const found = await searchSender(traces, 'r', scripts, look, { program: true });
  assert.equal(found.handed.text, 'from 3');
  assert.equal(found.hasProgram, false);
});

test('without a VM both are the same trace', async () => {
  const { traces } = sameRecords();
  const found = await searchSender(traces, 'r', scripts, look, { program: true });
  assert.equal(found.hasProgram, true);
  assert.equal(found.handed.text, 'from 3');
});

test('a trace is kept until one with the program is asked for, and that one serves both', { skip }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-once-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const recordsOf = async (source) => {
    const file = path.join(folder, `${source.length}.js`);
    fs.writeFileSync(file, source);
    const open = vmOpener(null);
    const got = [];
    for (const once of [true, true, false, false, true]) got.push((await open.records(file, { once })).records);
    return got.map((records) => got.indexOf(records));
  };
  const { code, seen } = programs.fnv1a;
  assert.deepEqual(await recordsOf(compile(code, { seed: 1 }).source(seen)), [0, 0, 2, 2, 2]);
  assert.deepEqual(await recordsOf('function add(a, b) { return a + b; } add(1, 2);'), [0, 0, 0, 0, 0]);
});
