// The VMs of js-confuser-vm keep the registers of all calls in one list, behind a header with noise.
// See src/call-frames.js.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { test } from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const LINES = { gcd: 13, fnv: 26, weigh: 40 };
const stopped = (why) => assert.fail(`stopped: ${why}`);

for (const strength of ['light', 'middle']) {
  for (const [name, most] of Object.entries(LINES)) {
    test(`js-confuser-vm ${strength}: ${name} is a function with variables`, { skip }, async () => {
      const { script, seen, inputs, fresh } = caseNamed(`confuser-vm-${strength}/${name}`);
      const choice = await chooseVm((await traceOf(script(seen)))[0], resultOf);
      // How large the first frame is came in with the object of the main function, and nothing proves it.
      // The trial changes that size too, and with another one the script runs another program. The code below is right.
      assert.equal(readingOf(choice).state, 'differs', JSON.stringify(readingOf(choice)));
      const { input, isUnused } = choice.chosen.trial.differs;
      assert.ok(isUnused, input);
      assert.match(input, /^argument 1, fn, (?:regCount|startPc) = /);
      const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
      assert.ok(code.split('\n').length <= most, code);
      for (const input of [...inputs, ...fresh]) {
        const original = vm.createContext({ performance });
        vm.runInContext(script(input), original);
        const page = vm.createContext({ stopped, unexplained: stopped });
        const memory = vm.runInContext('globalThis', page);
        memory.INPUT = structuredClone(input);
        vm.runInContext(`(${code})`, page)(memory);
        assert.equal(memory.OUTPUT, original.OUTPUT, code);
      }
    });
  }
}
