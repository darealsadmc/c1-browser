// What a program takes for granted, put together for the VM view.
import assert from 'node:assert/strict';
import test from 'node:test';
import { EACH_TIME, grantedRows } from '../src/granted.js';

const rests = (...conditions) => conditions.map((c) => c + EACH_TIME);
const row = (pc, count) => ({ pc, count });

test('conditions that differ only in the register are one row', () => {
  const leftOut = [
    { text: 'r3 < 256', pcs: [40, 8] },
    { text: 'r5 < 256', pcs: [12] },
    { text: 'r5 < 10', pcs: [12] },
  ];
  const rows = [row(8, 2), row(12, 5), row(40, 1), row(41, 9)];
  assert.deepEqual(grantedRows(rests('r3 < 256', 'r5 < 256', 'r5 < 10'), leftOut, rows), [
    { text: 'r3 < 256', alike: 2, names: ['r3', 'r5'], pcs: [8, 12, 40], seen: 8 },
    { text: 'r5 < 10', alike: 1, names: [], pcs: [12], seen: 5 },
  ]);
});

test('a place in a list is a register too, and several names of a condition stay together', () => {
  const [one, ...more] = grantedRows(rests('list[3] === mem1', 'list[7] === mem2'), [], []);
  assert.deepEqual([one.names, more], [['3 mem1', '7 mem2'], []]);
});

test('other texts, numbers and methods are other conditions', () => {
  const all = rests(
    'r1 === "a1"',
    'r1 === "a2"',
    'r1 === 0x12',
    'r1 === 0x13',
    'Math.log2(r1) > 1',
    'Math.log10(r1) > 1',
  );
  assert.equal(grantedRows(all, [], []).length, all.length);
});

test('what is no check of the interpreter has no address and no steps', () => {
  const [one] = grantedRows(['a value marked as assumed was the same each time'], [], [row(1, 1)]);
  assert.deepEqual(one, {
    text: 'a value marked as assumed was the same each time',
    alike: 1,
    names: [],
    pcs: [],
    seen: undefined,
  });
});
