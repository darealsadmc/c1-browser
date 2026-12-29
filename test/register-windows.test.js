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

const vm = (program, [x, y]) => `(function (x, y) {
  const c = ${JSON.stringify(asm(program))}, R = [-1, 0, x, y];
  let p = 0, b = 0, d = 0, v = 0;
  while (true) switch (c[p++]) {
    case 1: d = c[p++]; R[b + 2 + d] = c[p++]; break;
    case 2: d = c[p++]; R[b + 2 + d] = R[b + 2 + c[p++]] + R[b + 2 + c[p++]]; break;
    case 3: d = c[p++]; R[b + 2 + d] = R[b + 2 + c[p++]] % R[b + 2 + c[p++]]; break;
    case 4: d = c[p++]; if (!R[b + 2 + d]) p = c[p]; else p++; break;
    case 5: p = c[p]; break;
    case 6: {
      const to = c[p++], n = b + 2 + c[p++];
      p++; // Where the result goes, which the function reads when it goes back
      R[n + 2] = R[b + 2 + c[p++]];
      R[n + 3] = R[b + 2 + c[p++]];
      R[n] = p;
      R[n + 1] = b;
      b = n;
      p = to;
      break;
    }
    case 7:
      v = R[b + 2 + c[p++]];
      p = R[b];
      if (p < 0) return v;
      b = R[b + 1];
      R[b + 2 + c[p - 3]] = v;
      break;
  }
})(${x}, ${y})`;
const PROGRAMS = {
  'called twice': '6 f 4 2 0 1 6 f 4 3 2 0 2 2 2 3 7 2 f: 3 2 0 1 2 2 2 0 7 2',
  'with a loop': '6 g 4 2 0 1 2 2 2 0 7 2 g: 4 1 e 3 2 0 1 1 3 0 2 0 1 3 2 1 2 3 5 g e: 7 0',
  'that calls itself': '6 g 4 2 0 1 2 2 2 0 7 2 g: 4 1 e 3 2 0 1 6 g 4 3 1 2 7 3 e: 7 0',
};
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
