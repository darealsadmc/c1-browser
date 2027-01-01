// A VM that makes its handlers while it runs, and replaces one of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { late } from '../bench/late-vm.js';
import { harness } from '../src/verbs.js';
import { programOf, unrunVm } from './analysis.js';
import { desk } from './desk.js';
import { run, skip } from './hook.js';

test('an opcode whose handler is replaced is two opcodes', { skip }, async (t) => {
  const { recording, result } = await run(late.source([5]), true, null, ['--steps']);
  assert.equal(result, String(late.expected([5])));
  const vm = await unrunVm(recording.records);
  assert.deepEqual([vm.about.score.opcodes, vm.about.score.explained], [9, 9]);
  const { code } = programOf(vm);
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
