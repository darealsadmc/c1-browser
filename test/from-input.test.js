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
