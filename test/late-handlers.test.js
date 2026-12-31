// A VM that makes its handlers while it runs, and replaces one of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { late } from '../bench/late-vm.js';
import { decompile } from '../src/decompile.js';
import { explain, predicts } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { run, skip } from './hook.js';

test('an opcode whose handler is replaced is two opcodes', { skip }, async (t) => {
  const { recording, result } = await run(late.source([5]), true, null, ['--steps']);
  assert.equal(result, String(late.expected([5])));
  const lifted = lift(recording.records);
  const explained = explain(lifted);
  assert.deepEqual([explained.score.opcodes, explained.score.explained], [9, 9]);
  // Seven that were needed after the first one, which was there when the VM began, and the one the program asked for.
  assert.equal(lifted.made.length, 8);
  const { code } = decompile(lifted, explained);
  assert.doesNotMatch(code, /Function/);
  assert.match(code, /\+= r1[^]*\*= r1/);
  assert.equal(new Function(`return ${code}`)()(), late.expected([5]));

  const { store, file } = desk(t);
  const { opcodes } = await harness(store).call('vm', { recording: file('a.js', late.source([5])), show: 'opcodes', opcode: late.OPS.ADD }); // prettier-ignore
  assert.deepEqual(opcodes.map((o) => o.opcode), [9, "9'1"]); // prettier-ignore
  assert.match(opcodes[0].data.ways[0], /r\[a\] \+= r\[b\]/);
  assert.match(opcodes[1].data.ways[0], /r\[a\] \*= r\[b\]/);
  assert.match(opcodes[0].data.handler_made[0], /by handler in script \d+: r\[C\[p\]\]=r\[C\[p\]\]\+r/);
  assert.match(
    opcodes[1].data.handler_made[0],
    /during opcode 6 at 23, by \S.* in script \d+: r\[C\[p\]\]=r\[C\[p\]\]\*r/,
  );
});

test('a formula is wrong if one of its results is, also when another cannot be worked out', () => {
  const shape = {
    conditions: [],
    calls: [],
    effects: [
      { place: 'a', target: null, f: ['given', 'x'] },
      { place: 'b', target: null, f: ['num', 1] },
    ],
  };
  const real = (b) => ({ at: {}, real: new Map([['a', 5], ['b', b]]) }); // prettier-ignore
  assert.equal(predicts(shape, real(1), {}, {}), null);
  assert.equal(predicts(shape, real(2), {}, {}), false);
});
