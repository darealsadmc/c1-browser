// Notes at the nodes of formulas, and what is known of registers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteBook } from '../src/node-notes.js';
import { Registers } from '../src/registers.js';

test('a note belongs to one book and one node, and a copy of the node does not have it', () => {
  const [one, other] = [noteBook(), noteBook()];
  const node = { op: 'const', args: [], v: 1 };
  one.set(node, false);
  assert.equal(one.get(node), false);
  assert.equal(other.get(node), undefined);
  other.set(node, 'b');
  one.set(node, true);
  assert.deepEqual([one.get(node), other.get(node)], [true, 'b']);
  assert.equal(one.get({ ...node, v: 2 }), undefined);
  assert.equal(JSON.stringify(node), '{"op":"const","args":[],"v":1}');
});

test('a register says what is usual until something else was put there, and the last word counts', () => {
  const registers = new Registers(false);
  registers.set(1, 'r0', false);
  assert.equal(registers.get(1, 'r0'), false);
  registers.set(1, 'r1', true);
  assert.deepEqual([registers.get(1, 'r1'), registers.get(1, 'r0'), registers.get(2, 'r1')], [true, false, false]);
  registers.set(1, 'r1', false);
  assert.equal(registers.get(1, 'r1'), false);
});
