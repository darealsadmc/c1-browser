// Programs with functions of their own: the code we make has to give the right result for arguments never recorded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { functionVms } from '../bench/function-vms.js';
import { programOf, Ref, unrunVm } from './analysis.js';
import { run, skip } from './hook.js';

for (const [name, { source, expected, seen, unseen, functions: count = 1 }] of Object.entries(functionVms)) {
  test(`functions of a program that call themselves: ${name}`, { skip }, async () => {
    const { recording, result } = await run(source(seen), true, null, ['--steps=all']);
    assert.equal(result, String(expected(seen)));
    const found = await unrunVm(recording.records);
    assert.equal(found.about.score.explained, found.about.score.opcodes);
    const { code, params, functions } = programOf(found);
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
  const { code } = programOf(await unrunVm(recording.records));
  assert.match(code, /const f9 = \(\) => \{ \/\/ takes mem, r1, r2, r3; gives r0\n/);
});
