// Which values of an interpreter came in, asked of the class itself, without a script.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FromInput } from '../src/from-input.js';
import { Ref } from '../src/shadow.js';

const constant = (v) => ({ op: 'const', args: [], v });
const argument = (frame, n, v) => ({ op: 'reg', args: [], frame, name: `a${n}`, v });
const entry = (object, n, v) => ({ op: 'cell', args: [object, constant(n)], cell: `${object.v.id}.${n}`, v });
const put = (incoming, object, n, node) => incoming.write(`${object.id}.${n}`, node, { v: object }, true);

test('what the interpreter hands around in a list of its own did not come in', () => {
  const incoming = new FromInput(() => false);
  const [outer, inner] = [{ id: 1 }, { id: 2 }];
  const [input, state] = [new Ref(10, 'Array', '2'), new Ref(11, 'Array', '3')];
  put(incoming, input, 0, constant(5)); // The list for the first call was made entry by entry
  incoming.enter(outer, undefined, [undefined, constant(input)], true);
  const x = argument(1, 0, input);
  assert.equal(incoming.has(entry(x, 0, 5)), true);
  assert.equal(incoming.has(entry(x, 1, 9)), true, 'an entry that nobody wrote');
  put(incoming, state, 0, constant(77));
  put(incoming, state, 1, entry(x, 1, 9));
  incoming.enter(inner, outer, [undefined, constant(state), constant(3)], true);
  const s = argument(2, 0, state);
  assert.equal(incoming.has(entry(s, 0, 77)), false, 'a key that stands in the code');
  assert.equal(incoming.has(entry(s, 1, 9)), true, 'a number of the input in the same list');
  assert.equal(incoming.has(argument(2, 1, 3)), false);
});

test('a loader without arguments, or with an object of the browser, is not the call that brings the input', () => {
  const incoming = new FromInput(() => false);
  const windowNode = { op: 'cell', args: [constant(new Ref(1, 'object', 'global')), constant('Math')], v: new Ref(2, 'object', 'Math') }; // prettier-ignore
  const [loader, wrapped, called] = [{ id: 1 }, { id: 2 }, { id: 3 }];
  incoming.enter(loader, undefined, [undefined], true);
  incoming.enter(wrapped, loader, [undefined, windowNode], true);
  incoming.enter(called, wrapped, [undefined, constant(5)], true);
  assert.equal(incoming.has(argument(3, 0, 5)), true);
});

test('what nobody knows the source of, and what the clock said, came in', () => {
  const incoming = new FromInput(() => false);
  const native = (about) => constant(new Ref(1, 'native', about));
  const call = (about, pure, v) => ({ op: 'call', args: [constant(2)], callee: native(about), name: about, pure, v });
  assert.equal(incoming.has({ op: 'given', args: [], what: 'error', v: 3 }), true);
  assert.equal(incoming.has(call('now', false, 17)), true);
  assert.equal(incoming.has(call('random', false, 0.5)), true);
  assert.equal(incoming.has(call('imul', true, 17)), false);
  assert.equal(incoming.has(call('toString', false, 'function () {}')), false);
  assert.equal(incoming.has(call('slice', false, new Ref(5, 'Array', '2'))), false, 'an object, whose entries tell');
});

test('the first number of a program does not count, although nobody knows then that it is one', () => {
  let program = null;
  const incoming = new FromInput((object) => object === program);
  const [code, state] = [new Ref(10, 'Array', '9'), new Ref(11, 'Array', '2')];
  incoming.enter({ id: 1 }, undefined, [undefined, constant(code), constant(state)], true);
  const [c, s] = [argument(1, 0, code), argument(1, 1, state)];
  const first = entry(c, 0, 7);
  incoming.put({ id: 1 }, 'r0', first);
  put(incoming, state, 0, first);
  const held = [{ op: 'reg', args: [], frame: 1, name: 'r0', v: 7 }, entry(s, 0, 7), { op: '+', args: [first, constant(1)], v: 8 }]; // prettier-ignore
  assert.deepEqual(held.map((node) => incoming.has(node)), [true, true, true]); // prettier-ignore
  program = code;
  assert.deepEqual(held.map((node) => incoming.has(node)), [false, false, false]); // prettier-ignore
  assert.equal(incoming.has(entry(s, 1, 5)), true);
});
