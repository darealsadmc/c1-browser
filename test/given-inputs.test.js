// What a VM was given is an input, also when the call has it as a number in the code, when it is nothing, and wherever
// the VM keeps it. The program that comes out has to be right for other inputs as well.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// (input + 2) * 3 + 4, read once from the beginning to the end.
const vm = (input) => `var stack = [], at = 0, code = [0, 1, 2, 2, 1, 3, 3, 1, 4, 2, 4];
  while (true) switch (code[at++]) {
    case 0: stack.push(${input}); break;
    case 1: stack.push(code[at++]); break;
    case 2: stack.push(stack.pop() + stack.pop()); break;
    case 3: stack.push(stack.pop() * stack.pop()); break;
    case 4: return stack.pop();
  }`;
const PLACES = {
  'as an argument': (v) => `(function (input) { ${vm('input')} })(${v})`,
  'in a variable of its own': (v) => `(function (input) { var own = input; ${vm('own')} })(${v})`,
  'in a function around it': (v) => `(function (input) { return (function () { ${vm('input')} })(); })(${v})`,
};
for (const [name, script] of Object.entries(PLACES)) {
  test(`an input is an input, given ${name}`, { skip }, async () => {
    // There are only a few other inputs to try for the last two.
    for (const [given, state] of [
      ['5', 'checked'],
      ['0', 'checked'],
      ["''", 'checked'],
      ['null', 'fits'],
      ['false', 'fits'],
    ]) {
      const [records] = await traceOf(script(given));
      const choice = await chooseVm(records, resultOf);
      const reading = readingOf(choice);
      assert.equal(reading.state, state, `${given}: ${reading.candidates[0]?.dropped}`);
      const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
      assert.equal(params.length, 1, code);
      const program = new Function(`return ${code}`)();
      for (const other of [7, -1, 0]) assert.equal(program(other), (other + 2) * 3 + 4, code);
    }
  });
}

test('a calculated value in a field is no constant', { skip }, async () => {
  const [records] = await traceOf(
    `(function (input) { const box = {}; box.first = input[0] * 2; ${vm('box.first')} })([5])`,
  );
  const { chosen } = await chooseVm(records, resultOf);
  const { code, params } = decompile(chosen.lifted, chosen.explained);
  const program = new Function(`return ${code}`)();
  for (const first of [10, 3]) {
    const given = params.map(({ value }) => (value === 10 ? first : { first }));
    assert.equal(program(...given), (first + 2) * 3 + 4, code);
  }
});
