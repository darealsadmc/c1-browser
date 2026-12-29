// Numbers that a VM joins to a text: `text + -5` is not `text - 5`, and `text + 5 + 5` is not `text + 10`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { run, skip } from './hook.js';

// 0 pushes the input, 1 a number, 2 a text, 3 adds, 4 ends.
const APART = [0, 2, 3, 1, 3, 2, 3, 1, 3, 2, 3, 1, 3, 2, 3, 1, 3, 4];
const TOGETHER = [0, 2, 3, 1, 3, 1, 3, 1, 3, 2, 3, 1, 3, 1, 3, 4];
const vm = (number, code) => `(function (input) {
  var code = [${code}], stack = [], at = 0;
  while (true) {
    switch (code[at++]) {
      case 0: stack.push(input); break;
      case 1: stack.push(${number}); break;
      case 2: stack.push(':'); break;
      case 3: { const right = stack.pop(), left = stack.pop(); stack.push(left + right); break; }
      case 4: return stack.pop();
    }
  }
})(31337)`;

async function decompiled(number, program) {
  const { recording, result } = await run(vm(number, program), true, undefined, ['--steps']);
  const lifted = lift(recording.records);
  const { code } = decompile(lifted, explain(lifted));
  return { got: new Function(`return (${code})()`)(), code, result };
}

test('a number joined to a text stays joined', { skip }, async () => {
  const { got, code, result } = await decompiled('5', APART);
  assert.equal(got, result, code);
});

test('a negative number joined to a text stays joined', { skip, todo: 'VM decompiler' }, async () => {
  const { got, code, result } = await decompiled('-5', APART);
  assert.equal(got, result, code);
});

test('two numbers joined to a text are not added up', { skip, todo: 'VM decompiler' }, async () => {
  const { got, code, result } = await decompiled('5', TOGETHER);
  assert.equal(got, result, code);
});
