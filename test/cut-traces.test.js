// A trace that reached its length says so, and whoever finds no program in it is told that.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { behindEval } from '../bench/eval-vm.js';
import { programs } from '../bench/programs.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { vmOpener } from '../src/vm-recording.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const options = { skip: noHook || noCore };

test('a trace that reached its length says so', options, async () => {
  const script = 'let h = 0; for (let i = 0; i < 9000; i++) h = h * 31 + i | 0; h;';
  const whole = await traceOf(script);
  const cut = await traceOf(script, undefined, 20_000);
  assert.deepEqual(whole.notes, []);
  assert.match(cut.notes.join(), /reached the length .* what ran later is missing/);
  const [all, part] = [whole, cut].map(([records]) => stepsOf(records).length);
  assert.ok(part > 0 && part < all, `${part} of ${all} bytes`);
});

test('no program found in a trace that was cut is explained by the cut', options, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-cut-'));
  const file = path.join(folder, 'cut.c1rec');
  try {
    // Only the loader is in the trace, which decodes the text of the VM.
    await traceOf(behindEval(programs.fnv1a.code, { seed: 5 }).source(programs.fnv1a.seen), undefined, 60_000, file);
    await assert.rejects(
      vmOpener({ dir: folder })(file),
      /^Error: the trace reached the length .* In the part that is/,
    );
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
});
