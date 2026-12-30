// A VM whose function runs the same interpreter once more before its own loop begins. The outer one is on the stack all
// that time, and none of the instructions of the inner one are its own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { ValuesBefore } from '../src/values-before.js';
import { skip } from './hook.js';

// do { h = Math.imul(h + n, 31) } while (--n); return h
const PROGRAM = [1, 0, 2, 7, 3, 2, 31, 4, 5, 0, 6, 1, 7];
const body = (at, begin) => `
    const C = [${PROGRAM}], S = [], R = [h];
    ${begin}
    R[0] = h;
    const H = [,
      () => { S.push(R[C[${at}++]]); },
      () => { S.push(C[${at}++]); },
      () => { const b = S.pop(); S.push(S.pop() + b | 0); },
      () => { const b = S.pop(); S.push(Math.imul(S.pop(), b)); },
      () => { R[C[${at}++]] = S.pop(); },
      () => { const to = C[${at}++]; if (--n) ${at} = to - 1; },
      () => { out = R[0]; ${at} = -1; },
    ];
    while (${at} >= 0) H[C[${at}++]]();
    return out;`;
const inClass = (begin) => `(new (class {
  p = 0;
  run(h, n) { const o = this; let out; ${body('o.p', begin)} }
})()).run(5, 4)`;
const inFunction = (begin) => `(function run(h, n) { let p = 0, out; ${body('p', begin)} })(5, 4)`;

const CHECKED = {
  'another object of the class runs first': inClass('if (n > 3) h = new this.constructor().run(h, 3);'),
  'the function calls itself before its loop': inFunction('if (n > 3) h = run(h, 3);'),
  'the function calls itself twice before its loop': inFunction('if (n > 3) { h = run(h, 3); h = run(h, 2); }'),
};
// In the innermost function another `n` would have replaced `h`, and in the others `h` is worked out before the loop,
// so no input can be changed. All instructions are explained, and the answer says why nothing was tried.
const FITS = {
  'three of them on top of each other': inFunction('if (n > 2) h = run(h, n - 1);'),
  'a loop of another kind runs before it': inFunction('for (let k = 0; k < 3; k++) h += k; if (n > 3) h = run(h, 3);'),
};
const RUNS = { 'the function calls itself twice before its loop': 3, 'three of them on top of each other': 3 };
for (const [name, script] of Object.entries({ ...CHECKED, ...FITS }))
  test(name, { skip }, async () => {
    const [records] = await traceOf(script);
    const choice = await chooseVm(records, resultOf);
    const { state, why } = readingOf(choice);
    const { steps, stepsExplained } = choice.chosen.explained.score;
    assert.equal(stepsExplained, steps, `${stepsExplained} of ${steps}`);
    assert.equal(state, name in CHECKED ? 'checked' : 'fits', why.join('; '));
    assert.equal(choice.chosen.lifted.runs.length, name in RUNS ? RUNS[name] : 2);
  });

// Both functions have set their variables before the inner loop begins, under the same names.
test('each run finds the variables that were set for it', () => {
  const values = new ValuesBefore();
  const [outer, inner] = [1, 2].map((id) => ({ id, code: { number: 7 } }));
  const [first, second] = [new Set([0]), new Set([1])];
  values.enter(outer);
  values.put(outer, 'f7.r0', 'of the outer one');
  values.write('20.3', 's0.3', 'of the outer one', second, 0);
  values.enter(inner);
  values.put(inner, 'f7.r1', 'of the inner one');
  values.write('30.3', 's0.3', 'of the inner one', first, 0);
  values.begin(0);
  assert.deepEqual(Object.fromEntries(values), { 's0.3': 'of the inner one', 'f7.r1': 'of the inner one' });
  values.leave(inner);
  values.begin(1);
  assert.deepEqual(Object.fromEntries(values), { 's0.3': 'of the outer one', 'f7.r0': 'of the outer one' });
});
