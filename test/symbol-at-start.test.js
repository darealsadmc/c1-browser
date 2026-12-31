// A register that holds a symbol when the program begins. No text of code says which symbol it is, so the program has
// to take it from its caller, and its code has to be code.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// 1: r = typeof r, 2: r = r + r, 3: goes on elsewhere if r is small, 4: the end. The first program reads register 3 in
// every run, the second one only behind a jump that nobody recorded.
const FIRST = [3, 0, 99, 5, 4, 1, 4, 0, 2, 5, 4, 1, 1, 7, 1, 2, 5, 5, 7];
const PROGRAMS = {
  'read in every run': [...FIRST, 1, 6, 3, 2, 5, 5, 6, 4, 5],
  'read where no step came to': [...FIRST, 3, 0, 50, 29, 2, 5, 5, 1, 4, 5, 1, 6, 3, 2, 5, 5, 6, 4, 5],
};
const sourceOf = (program, held) => `(function (a, b, own) {
  const c = [${program}], made = ${held}, r = [a, b, 0, made]; let p = 0;
  for (;;) switch (c[p++]) {
    case 1: { const t = c[p++]; r[t] = typeof r[c[p++]]; break; }
    case 2: { const t = c[p++]; r[t] = r[c[p++]] + r[c[p++]]; break; }
    case 3: { const t = r[c[p++]], n = c[p++], to = c[p++]; if (t < n) p = to; break; }
    case 4: return r[c[p++]];
  }
})`;
const HELD = {
  'a symbol': "Symbol('k')",
  'a symbol without a name': 'Symbol()',
  'one of the language': 'Symbol.iterator',
  'one of all scripts': "Symbol.for('k')",
  'one that was given': 'own',
  'a number': '7',
};
for (const [name, held] of Object.entries(HELD))
  for (const [where, program] of Object.entries(PROGRAMS))
    test(`a program that begins with ${name}, ${where}`, { skip }, async () => {
      const source = sourceOf(program, held);
      const script = `${source}(90, 'z', Symbol('own'))`;
      const [records] = await traceOf(script);
      const { chosen, others } = await chooseVm(records, resultOf);
      // With a copy of the whole program, which says what stands where no step came to
      const [again] = await traceOf(script, (chosen ?? others[0]).dispatch.fetch);
      const lifted = lift(again);
      const { code } = decompile(lifted, explain(lifted));
      const [mine, asked] = [`(${code})`, source].map((text) => vm.runInNewContext(text));
      const more = held === '7' ? [] : [Symbol('own')];
      for (const a of [90, 7, 60, 0])
        try {
          assert.equal(mine(a, 'z', ...more), asked(a, 'z', Symbol('own')), code);
        } catch (e) {
          if (a === 90 || !/never went/.test(e.message)) throw e;
        }
    });
