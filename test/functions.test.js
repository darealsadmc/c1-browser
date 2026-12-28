// Programs with functions of their own: the code we make has to give the right result for arguments never recorded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { functionVms } from '../bench/function-vms.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { Ref } from '../src/shadow.js';
import { run, skip } from './hook.js';

for (const [name, { source, expected, seen, unseen }] of Object.entries(functionVms)) {
  test(`functions of a program that call themselves: ${name}`, { skip }, async () => {
    const { recording, result } = await run(source(seen), true, null, ['--steps=all']);
    assert.equal(result, String(expected(seen)));
    const lifted = lift(recording.records);
    const explained = explain(lifted);
    assert.equal(explained.score.explained, explained.score.opcodes);
    const { code, params, functions } = decompile(lifted, explained);
    assert.equal(functions, 1, code);
    const vm = new Function('stopped', `return ${code}`)((why) => assert.fail(why));
    // What is not an object is an argument, in the order it was used first.
    for (const input of [seen, ...unseen]) {
      const given = [...input];
      const answer = vm(...params.map(({ value }) => (value instanceof Ref ? [] : given.shift())));
      assert.equal(answer, expected(input), `${input}\n${code}`);
    }
  });
}
