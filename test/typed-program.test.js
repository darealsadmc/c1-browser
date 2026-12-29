// A VM whose program is a list of numbers of one size, and one that keeps something in a WeakMap: the decompiled
// program runs with the like of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asm } from '../bench/input-choices.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const PROGRAM = '1 1 3 b: 2 0 1 5 2 3 2 0 6 1 2 2 1 1 4 1 500 b 7 1';
// `own`: what the VM reads its program from. `before`: what the script does with the map before the VM runs.
const vm = (own, before, x) => `(function (x) {
  const c = ${own}, r = [x, 0, 0], kept = new WeakMap(), first = {};
  ${before}
  let p = 0;
  while (true) switch (c[p++]) {
    case 1: { const a = c[p++]; r[a] = c[p++]; break; }
    case 2: { const a = c[p++]; r[a] = r[a] + r[c[p++]]; break; }
    case 4: { const a = c[p++]; if (r[a] < c[p++]) p = c[p]; else p++; break; }
    case 5: { const a = c[p++], by = c[p++]; const o = {}; kept.set(o, r[c[p]] * by); p++; r[a] = o; break; }
    case 6: { const a = c[p++]; p++; r[2] = kept.get(r[2]) + (kept.has(first) ? kept.get(first) : 0); break; }
    case 7: return r[c[p]];
  }
})(${x})`;
const typed = (kind) => `new ${kind}(${JSON.stringify(asm(PROGRAM))})`;
const read = async (source) => readingOf(await chooseVm((await traceOf(source))[0], resultOf));

for (const kind of ['Uint16Array', 'Int32Array', 'Float32Array', 'Float64Array']) {
  test(`a program in a ${kind} runs with the recorded input`, { skip }, async () => {
    const reading = await read(vm(typed(kind), '', 4));
    assert.equal(reading.detail, String((0, eval)(vm(typed(kind), '', 4))), JSON.stringify(reading));
    assert.match(reading.state, /^(checked|assumed)$/);
  });
}

test('what a WeakMap held before is not in the recording, and that is no fault of the program', { skip }, async () => {
  const reading = await read(vm(typed('Uint16Array'), 'kept.set(first, 7);', 4));
  assert.equal(reading.state, 'open', JSON.stringify(reading));
  assert.match(reading.why.join(), /not in the recording|nobody recorded/);
});
