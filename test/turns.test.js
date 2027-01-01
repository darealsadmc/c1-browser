// A decompiled program that is run to be checked ends after a number of rounds, whatever else the computer does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { traceOf } from '../src/step-traces.js';
import { vmOf, wronglyRead } from './analysis.js';
import { skip } from './hook.js';

test('a program that goes round for ever is wrong, and not only slow', { skip }, async () => {
  const { code, seen } = programs.fnv1a;
  const script = compile(code, { seed: 3 }).source(seen);
  const endless = (text) => text.replace(/while \(.*\) \{/, 'while (true) {');
  const { reading } = await wronglyRead(script, endless);
  assert.equal(reading.state, 'wrong');
  assert.match(reading.why.join(), /with the recorded input it does not come to an end/);
});

test('a trace that is too much to follow ends with words, and every place is tried', { skip }, async () => {
  const { code, seen } = programs.md5;
  const [records] = await traceOf(compile(code, { seed: 3 }).source(seen));
  const { reading } = await vmOf(records, { megabytes: 1 });
  assert.match(reading.state, /^(open|none)$/);
  assert.match(reading.why[0], /stopped at step \d+ of the trace, \d+ % of it: it needs more than 1 MB/);
});
