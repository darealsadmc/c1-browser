// A VM that keeps the registers of all calls in one list, each call behind a base of its own, with the address to go
// back to and the base before in front of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asm } from '../bench/input-choices.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';
import { PROGRAMS, vm } from './window-vm.js';

for (const [name, program] of Object.entries(PROGRAMS)) {
  test(`registers behind the base of each call: a function ${name}`, { skip }, async () => {
    const choice = await chooseVm((await traceOf(vm(program, [48, 18])))[0], resultOf);
    const reading = readingOf(choice);
    // The program could write over the address to go back to, which lies among its registers.
    assert.equal(reading.state, 'assumed', JSON.stringify(reading));
    assert.equal(reading.assumed.length, 1);
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    const made = new Function('stopped', `return ${code}`)(assert.fail); // Our own code
    for (const input of [
      [48, 18],
      [7, 3],
      [10, 0],
      [5, 25],
      [9, 9],
    ])
      // prettier-ignore
      assert.equal(made([-1, 0, ...input], asm(program)), (0, eval)(vm(program, input)), code);
  });
}
