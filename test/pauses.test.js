// Loops of an interpreter that run a few instructions a call and go on at the next call.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { lift } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// From 40 to 33, down to 0 and then 9 * x.
const DOWN = [0, 40, 3, 7, 5, 6, 3, 0, 9, 1, 2, 4];
const script =
  (loop, code = DOWN) =>
  (x) => `(function (x) {
  const c = ${JSON.stringify(code)}, s = [];
  let p = 0, done = false;
  const H = [
    () => { s.push(c[p++]); }, () => { s.push(s.pop() * x); }, () => { s.push(s.pop() + s.pop()); },
    () => { s.push(s.pop() ^ 9); }, () => { done = true; }, () => { s.push(s[s.length - 1]); },
    () => { const t = c[p++]; if (s.pop() > 0) p = t; }, () => { s.push(s.pop() - 1); },
  ];
  ${loop}
  return s.pop();
})(${x})`;
const SOME = 'const some = (n) => { while (n-- && !done) H[c[p++]](); };';
const read = async (source, result) => {
  assert.equal(vm.runInNewContext(source(5)), result);
  const [records] = await traceOf(source(5));
  const choice = await chooseVm(records, resultOf);
  assert.ok(choice.chosen);
  const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
  assert.equal(readingOf(choice).state, 'checked', code);
  return { code, params, lifted: choice.chosen.lifted };
};

for (const [name, loop] of [
  ['three at a time', `${SOME} while (!done) some(3);`],
  ['as many as one round of the loop in the program has', `${SOME} while (!done) some(4);`],
  ['counted up', 'const some = (n) => { for (let i = 0; i < n && !done; i++) H[c[p++]](); }; while (!done) some(5);'],
  ['asked at the end', 'const some = (n) => { do H[c[p++]](); while (--n && !done); }; do some(5); while (!done);'],
  [
    'the loop says whether it goes on',
    'const some = (n) => { while (n--) { if (done) return false; H[c[p++]](); } return true; }; while (some(6));',
  ],
])
  test(`a loop that pauses is one run, and the pauses are not in the program: ${name}`, { skip }, async () => {
    const { code, params, lifted } = await read(script(loop), 45);
    assert.equal(lifted.runs.length, 1);
    assert.deepEqual(params.map(({ value }) => value), [5], code); // prettier-ignore
    assert.doesNotMatch(code, /if \(/, code);
  });

test('a count that the program reads stays in it', { skip }, async () => {
  const loop = `let left = 0; H.push(() => { s.push(left); });
    const some = (n) => { left = n; while (left-- && !done) H[c[p++]](); }; while (!done) some(5);`;
  await read(script(loop, [0, 40, 3, 7, 5, 6, 3, 8, 0, 9, 1, 2, 4]), 48);
});

// Whether it runs nothing at all if it is called with 0 is a question that had one answer only.
test('a count that is another one for each call', { skip }, async () => {
  const { lifted } = await read(script(`let k = 1; ${SOME} while (!done) some(k++);`), 45);
  assert.equal(lifted.runs.length, 1);
});

test('pauses that are counted and given back stay in the program', { skip }, async () => {
  const loop = `${SOME} let rounds = 0; while (!done) { some(5); rounds++; } s.push(s.pop() + rounds);`;
  await read(script(loop), 66);
});

test('a pause in which something else is done is the end of a run', { skip }, async () => {
  const loop = `const log = []; ${SOME} while (!done) { some(5); log.push(p); } s.push(s.pop() + log.length);`;
  const [records] = await traceOf(script(loop)(5));
  const choice = await chooseVm(records, resultOf);
  assert.notEqual(readingOf(choice).state, 'checked');
});

test('a program that starts again each time is not one run', { skip }, async () => {
  const loop = `const run = () => { while (!done) H[c[p++]](); };
    for (let k = 0; k < 4; k++) { p = 0; done = false; run(); }`;
  const [records] = await traceOf(script(loop)(5));
  const choice = await chooseVm(records, resultOf);
  const all = [choice.chosen, ...choice.others].filter(Boolean);
  assert.ok(all.length);
  // Of a place that was turned down only the reasons are kept, so each is read again.
  for (const { dispatch } of all) assert.ok(!lift(records, { dispatch }).dispatch.isPausing);
  assert.notEqual(readingOf(choice).state, 'checked');
});
