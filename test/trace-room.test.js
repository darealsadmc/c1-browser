// How long a trace may get: what is free decides, and whoever reads a trace that ended there hears it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import os from 'node:os';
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
