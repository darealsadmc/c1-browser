// A script that decodes its program first has two loops that look like a dispatcher. The one that is shown has to be
// the program: run on the recorded input, it gives what the script gave.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { run, skip } from './hook.js';

// ((a * b) + 1) * b, ((... + 2) * b and so on: two numbers in, one number out.
const program = [0, 0, 0, 1, 3];
for (let k = 1; k < 9; k++) program.push(1, k, 2, 0, 1, 3);
program.push(4);
const text = Buffer.from(program).toString('base64').replace(/=+$/, '');

const vm = (guard) => `(function (a, b) {
  var letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var text = '${text}', code = [], bits = 0, have = 0;
  for (var i = 0; i < text.length; i++) {
    var c = letters.indexOf(text[i]);
    ${guard}
    bits = bits << 6 | c;
    have += 6;
    if (have > 7) { have -= 8; code.push(bits >> have & 255); }
  }
  var stack = [], input = [a, b], at = 0;
  while (true) {
    switch (code[at++]) {
      case 0: stack.push(input[code[at++]]); break;
      case 1: stack.push(code[at++]); break;
      case 2: stack.push(stack.pop() + stack.pop()); break;
      case 3: stack.push(stack.pop() * stack.pop()); break;
      case 4: return stack.pop();
    }
  }
})(987654, 31337)`;

async function shown(guard) {
  const { recording, result } = await run(vm(guard), true, undefined, ['--steps']);
  const { chosen } = await chooseVm(recording.records, resultOf);
  const { code } = decompile(chosen.lifted, chosen.explained);
  const stop = () => assert.fail('stopped on the recorded input');
  return { got: String(new Function('stopped', 'unexplained', `return (${code})()`)(stop, stop)), result };
}

test('the program is shown, not the loop that decodes it', { skip }, async () => {
  const { got, result } = await shown('');
  assert.equal(got, result);
});

test('a decoder that stops at a foreign letter is not taken for the program', { skip }, async () => {
  const { got, result } = await shown('if (c < 0) break;');
  assert.equal(got, result);
});

// ((input * 3) + input) and so on. The same program, called with a number and with values that count as nothing.
const simple = (input) => `(function (input) {
  var code = [0, 1, 3, 3, 1, 4, 2, 0, 2, 1, 2, 3, 0, 2, 1, 9, 2, 4], stack = [], at = 0;
  while (true) {
    switch (code[at++]) {
      case 0: stack.push(input); break;
      case 1: stack.push(code[at++]); break;
      case 2: stack.push(stack.pop() + stack.pop()); break;
      case 3: stack.push(stack.pop() * stack.pop()); break;
      case 4: return stack.pop();
    }
  }
})(${input})`;
for (const input of ['5', '0', 'null', 'false']) {
  const todo = input === '5' ? undefined : 'A wrong dispatcher says so';
  test(`a VM that was given ${input} is a VM`, { skip, todo }, async () => {
    const { recording } = await run(simple(input), true, undefined, ['--steps']);
    const reading = readingOf(await chooseVm(recording.records, resultOf));
    assert.equal(reading.state, 'checked', reading.candidates[0]?.dropped);
  });
}
