// What the formulas of an instruction still leave open.
import assert from 'node:assert/strict';
import test from 'node:test';
import { openParts } from '../src/open-parts.js';

const names = new Map([[JSON.stringify(['object', 'o1']), { name: 'r' }]]);
const cell = (holder, n) => ['cell', holder, ['num', n]];

test('a read of the program that is left is open, with the cell it takes', () => {
  const read = cell(['op', 0], 1);
  assert.deepEqual(openParts([['+', read, ['num', 1]], read], names), ['op0[1]']);
  assert.deepEqual(openParts([['+', ['op', 2], ['num', 1]]], names), ['op2']);
  // It says which cell of another list is taken, so that list is not a part of the program.
  assert.deepEqual(openParts([['cell', ['object', 'o1'], read]], names), ['op0[1]']);
});

test('an object is open as long as nothing names it, and an address never is', () => {
  assert.deepEqual(openParts([cell(['object', 'o1'], 3)], names), []);
  assert.deepEqual(openParts([cell(['object', 'o#125'], 3)], names), ['o#125']);
  assert.deepEqual(openParts([['+', ['pc', 2], ['var', 'v']]], names), []);
});
