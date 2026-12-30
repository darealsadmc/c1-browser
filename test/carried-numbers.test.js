// Numbers that every way into a block brings along, see src/carried-numbers.js.
import assert from 'node:assert/strict';
import test from 'node:test';
import { carryNumbers, reached } from '../src/carried-numbers.js';
import { num, UNKNOWN } from '../src/formula.js';

const [v, w, x] = ['v', 'w', 'x'].map((name) => ['var', name]);
const places = { isOwn: ([, name]) => name !== 'x' };
const about = { variable: () => UNKNOWN, object: () => UNKNOWN, read: () => UNKNOWN, results: [] };
const block = (id, body, end) => ({ id, body, end });
const set = (to, f, more) => ({ to, f, ...more });
const carry = (blocks, first) => carryNumbers(blocks, 'a', places, about, first);
// What `w` gets in block b, when block a runs before it.
const behind = (body) => {
  const b = block('b', [set(w, ['+', v, num(1)])], { returns: w });
  carry([block('a', body, { go: 'b' }), b]);
  return b.body[0].f;
};

test('a number goes on into the next block', () => {
  assert.deepEqual(behind([set(v, num(8))]), num(9));
});

test('what is not known to be that number stays a question', () => {
  const asked = ['+', v, num(1)];
  assert.deepEqual(behind([set(v, x)]), asked);
  assert.deepEqual(behind([set(v, num(8)), set(v, x)]), asked);
  assert.deepEqual(behind([set(v, Object.assign(num(8), { 2: 'assumed' }))]), asked);
  // An instruction without an explanation and a function of the program can change every variable.
  assert.deepEqual(behind([set(v, num(8)), set(['unused'], x, { wild: true })]), asked);
  assert.deepEqual(behind([set(v, num(8)), set(['unused'], x, { fn: 'f' })]), asked);
});

test('a variable that others see as well is never taken for a number', () => {
  const b = block('b', [set(w, ['+', x, num(1)])], { returns: w });
  assert.equal(carry([block('a', [set(x, num(8))], { go: 'b' }), b]), false);
  assert.deepEqual(b.body[0].f, ['+', x, num(1)]);
});

test('two ways have to bring the same, and 0 is not -0', () => {
  const both = (one, other) => {
    const c = block('c', [], { returns: v });
    const a = block('a', [], { test: x, yes: { go: 'b' }, no: { go: 'd' } });
    carry([a, block('b', [set(v, num(one))], { go: 'c' }), block('d', [set(v, num(other))], { go: 'c' }), c]);
    return c.end.returns;
  };
  assert.deepEqual(both(4, 4), num(4));
  assert.deepEqual(both(4, 5), v);
  assert.deepEqual(both(0, -0), v);
});

test('a loop that changes the number has none', () => {
  const b = block('b', [set(v, ['+', v, num(1)])], { test: ['<', v, x], yes: { go: 'b' }, no: { returns: v } });
  carry([block('a', [set(v, num(0))], { go: 'b' }), b]);
  assert.deepEqual(b.body[0].f, ['+', v, num(1)]);
  assert.deepEqual(b.end.no.returns, v);
});

test('a question that a number answers is gone, and what stood behind the other answer as well', () => {
  const blocks = [
    block('a', [set(v, num(8))], { test: ['===', v, num(8)], yes: { go: 'b' }, no: { go: 'c' } }),
    block('b', [], { returns: x }),
    block('c', [], { stop: 'never' }),
  ];
  assert.equal(carry(blocks), true);
  assert.deepEqual(blocks[0].end, { go: 'b' });
  assert.deepEqual(
    reached(blocks, 'a').map((b) => b.id),
    ['a', 'b'],
  );
  assert.equal(carry(blocks), false);
});

test('behind the answer yes the variable is that number, but not for 0, which can be -0', () => {
  const after = (n) => {
    const b = block('b', [], { returns: v });
    carry([block('a', [], { test: ['===', v, num(n)], yes: { go: 'b' }, no: { stop: 'other' } }), b]);
    return b.end.returns;
  };
  assert.deepEqual(after(8), num(8));
  assert.deepEqual(after(0), v);
});
