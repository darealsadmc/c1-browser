// A handler that reads a list of operands in a loop, and has more loops behind it that go by what the program holds.
// The first loop is gone at each address, and the others stay loops that know where the program goes on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asm } from '../bench/input-choices.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// 2 a most n x1 … xn m: doubles register a and adds one of the n registers, until that is over register m, or `most`
// times. How often it does so depends on the input.
const vm = (program, x) => `(function (x) {
  const c = ${JSON.stringify(asm(program))}, r = [x, 0, 0, 0, 0];
  let p = 0;
  while (true) switch (c[p++]) {
    case 1: { const a = c[p++]; r[a] = c[p++]; break; }
    case 2: {
      const a = c[p++], most = c[p++], n = c[p++], from = new Array(n);
      for (let i = 0; i < n; i++) from[i] = r[c[p++]];
      let k = 0, sum = r[a];
      while (sum < r[c[p]] && k < most) { sum = sum * 2 + from[k % n]; k++; }
      p++;
      r[a] = sum;
      break;
    }
    case 3: { const a = c[p++]; r[a] = r[a] - r[c[p++]]; break; }
    case 4: { const a = c[p++], most = c[p++]; if (r[a] < most) p = c[p]; else p++; break; }
    case 5: return r[c[p]];
  }
})(${x})`;
const PROGRAM = '1 1 3 1 2 90 1 3 200 b: 2 0 2 2 1 2 3 2 2 9 3 1 0 1 3 3 2 1 4 0 150 b 3 0 2 3 0 1 5 0';

test('operands that a loop reads are known at each address, and the loops behind it stay', { skip }, async () => {
  const choice = await chooseVm((await traceOf(vm(PROGRAM, 4)))[0], resultOf);
  assert.ok(choice.chosen, JSON.stringify(readingOf(choice)));
  const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
  assert.doesNotMatch(code, /unexplained/);
  assert.match(code, /while|for/);
  const run = new Function('stopped', `return ${code}`)(assert.fail); // Our own code
  for (const x of [4, 1, 60, 85, 1.5]) assert.equal(run(x), (0, eval)(vm(PROGRAM, x)), code);
});
