// How long a trace may get: what is free decides, and whoever reads a trace that ended there hears it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import os from 'node:os';
import { Threads } from '../src/step-threads.js';
import { traceOf } from '../src/step-traces.js';
import { traceRoom } from '../src/trace-room.js';
import { skip } from './hook.js';

test('the disk or the memory decides, whichever has less', (t) => {
  const was = process.env.C1_MEGABYTES;
  delete process.env.C1_MEGABYTES;
  t.after(() => {
    if (was !== undefined) process.env.C1_MEGABYTES = was;
  });
  const room = (memory, disk) => traceRoom(os.tmpdir(), { memory, disk });
  assert.deepEqual(room(4000, 100_000), { memory: 4000, megabytes: 1000, why: '1000 MB: more would not fit into the memory that is free' }); // prettier-ignore
  assert.deepEqual(room(4000, 10_300), { memory: 4000, megabytes: 60, why: '60 MB: 10240 MB of the disk stay free' });
  assert.equal(room(64_000, 1e6).megabytes, 16_000, 'nothing but the computer decides');
  assert.equal(room(4000, 0).megabytes, 1, 'a trace is written in any case');
  process.env.C1_MEGABYTES = '400';
  assert.equal(room(4000, 100_000).megabytes, 100, 'who starts C1 can give it less');
  assert.equal(room(4000, 100_000).memory, 512, 'the program that writes it needs some');
  assert.ok(traceRoom(os.tmpdir()).megabytes >= 1, 'asked of this computer');
});

test('a trace that found no room says how much there was and why', { skip }, async (t) => {
  const was = process.env.C1_MEGABYTES;
  process.env.C1_MEGABYTES = '4';
  t.after(() => {
    process.env.C1_MEGABYTES = was;
  });
  const { notes } = await traceOf('let n = 0; for (let i = 0; i < 500_000; i++) n = (n + i) | 0; n;');
  assert.match(notes[0], /ends there: .* is missing\. It could have 1 MB: more would not fit into the memory/);
});

test('nothing is read behind steps that were lost, and that is said', () => {
  const threads = new Threads([]);
  const steps = (value) => ({ kind: 'Steps', process: 1, stream: 1, fields: { flags: 0, value } });
  for (const value of [Buffer.of(1, 2), null, Buffer.of(3)]) threads.take(steps(value));
  const [records, ...more] = threads.sorted();
  assert.deepEqual([records.map((r) => [...r.fields.value]), more.length], [[[1, 2]], 0]);
  assert.match(threads.sorted().notes.join(), /records of the steps were lost .* is missing/);
});

// The program that runs the script writes its file while the script runs.
test('a trace longer than what the V8 test program holds at a time is whole', { skip }, async () => {
  const script = `const list = Array.from({ length: 2000 }, (_, i) => 'text ' + i); let n = 0;
    for (let k = 0; k < 1900; k++) for (let i = 0; i < 2000; i += 1) n = (n + list[i].length * k) | 0; n;`;
  const was = process.env.C1_MEGABYTES;
  process.env.C1_MEGABYTES = '4000';
  const { 0: records, notes } = await traceOf(script).finally(() => {
    if (was === undefined) delete process.env.C1_MEGABYTES;
    else process.env.C1_MEGABYTES = was;
  });
  assert.doesNotMatch(notes.join(), /reached the length|were lost/);
  const size = records.filter((r) => r.kind === 'Steps').reduce((sum, r) => sum + r.fields.value.length, 0);
  assert.ok(size > 130 << 20, `only ${size} bytes of steps`);
});
