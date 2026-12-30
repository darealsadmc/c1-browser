// What a lift leaves in memory, and what it does without when a program is too long for all of its formulas.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lift } from '../src/lift.js';
import { collect, memory } from '../src/platform.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const ROUNDS = 30_000;
// One instruction in each round, and what the program counter holds is made of what it held before.
const CODE = `const kinds = [0, 1, 2, 1, 0, 2, 2, 1]; let n = 0;
for (let k = 0; k < ${ROUNDS}; k++) switch (kinds[k & 7]) { case 0: n++; break; case 1: n += 2; break; case 2: n ^= k; }`;
const used = () => {
  collect();
  return memory().used;
};

test('the values of the trace are gone when it is lifted', { skip }, async () => {
  const [records] = await traceOf(CODE);
  const before = used();
  const lifted = lift(records);
  const each = (used() - before) / ROUNDS;
  assert.equal(lifted.steps.length, ROUNDS);
  assert.ok(each < 2300, `${Math.round(each)} bytes for each instruction`);
});

test('a program that fills the memory has formulas for its first part and values for all', { skip }, async () => {
  const [records] = await traceOf(CODE);
  const lifted = lift(records, { limits: { megabytes: 60 } });
  assert.equal(lifted.ended, undefined);
  assert.equal(lifted.cut, ROUNDS);
  assert.equal(lifted.states.length, ROUNDS);
  const { length } = lifted.steps;
  assert.ok(length > ROUNDS / 10 && length < ROUNDS, `${length} have formulas`);
});
