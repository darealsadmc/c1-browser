// Programs with functions of their own: the code we make has to give the right result for arguments never recorded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { functionVms } from '../bench/function-vms.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { Ref } from '../src/shadow.js';
import { run, skip } from './hook.js';

for (const [name, { source, expected, seen, unseen, functions: count = 1 }] of Object.entries(functionVms)) {
  test(`functions of a program that call themselves: ${name}`, { skip }, async () => {
    const { recording, result } = await run(source(seen), true, null, ['--steps=all']);
    assert.equal(result, String(expected(seen)));
    const lifted = lift(recording.records);
    const explained = explain(lifted);
    assert.equal(explained.score.explained, explained.score.opcodes);
    const { code, params, functions } = decompile(lifted, explained);
    assert.equal(functions, count, code);
    const vm = new Function('stopped', `return ${code}`)((why) => assert.fail(why));
    // What is not an object is an argument, in the order it was used first. Behind them is what the interpreter counts.
    for (const input of [seen, ...unseen]) {
      const given = [...input];
      const answer = vm(
        ...params.map(({ value }) => (value instanceof Ref ? [] : given.length ? given.shift() : value)),
      );
      assert.equal(answer, expected(input), `${input}\n${code}`);
    }
  });
}

test('what a function takes and gives through shared registers', { skip }, async () => {
  const { source, seen } = functionVms.registers;
  const { recording } = await run(source(seen), true, null, ['--steps=all']);
  const lifted = lift(recording.records);
  const { code } = decompile(lifted, explain(lifted));
  assert.match(code, /const f9 = \(\) => \{ \/\/ takes mem, r1, r2, r3; gives r0\n/);
});
