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
  const { code, assumed } = decompile(lifted, explain(lifted));
  return { got: new Function(`return (${code})()`)(), code, result, assumed };
}

test('a number joined to a text stays joined', { skip }, async () => {
  const { got, code, result, assumed } = await decompiled('5', APART);
  assert.equal(got, result, code);
  assert.deepEqual(assumed, []);
});

test('a negative number joined to a text stays joined', { skip }, async () => {
  const { got, code, result } = await decompiled('-5', APART);
  assert.equal(got, result, code);
});

test('two numbers joined to a text are not added up', { skip }, async () => {
  const { got, code, result } = await decompiled('5', TOGETHER);
  assert.equal(got, result, code);
});

// With numbers alone the recorded result is right either way, so nothing but the rule itself can keep them apart.
test('what was only seen with numbers is right for a text too', { skip }, async () => {
  const { recording } = await run(vm('5', [0, 1, 3, 1, 3, 1, 3, 4]), true, undefined, ['--steps']);
  const lifted = lift(recording.records);
  const { code, assumed } = decompile(lifted, explain(lifted));
  assert.deepEqual(assumed, ['+ was only seen with numbers, in opcode 3: with a text it joins']);
  const again = new Function(`return (${code})`)();
  assert.equal(again('a'), 'a555', code);
  assert.equal(again(0.7), 0.7 + 5 + 5 + 5, code);
});
