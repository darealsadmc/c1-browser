// An input that the script calculated with, or put somewhere, before its VM begins is still an input.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// for (n = 4; n; n--) input = input * 3 + 1
const vm = (input) => `var r = [], at = 0, a, b;
  var code = [0, 1, 1, 4, 2, 0, 3, 3, 0, 1, 3, 1, -1, 4, 1, 4, 5, 0];
  while (true) switch (code[at++]) {
    case 0: r[0] = ${input}; break;
    case 1: a = code[at++]; r[a] = code[at++]; break;
    case 2: a = code[at++]; r[a] = r[a] * code[at++]; break;
    case 3: a = code[at++]; r[a] = r[a] + code[at++]; break;
    case 4: a = code[at++]; b = code[at++]; if (r[a]) at = b; break;
    case 5: return r[code[at++]];
  }`;
const inner = (before, input) => (v) => `(function (x) { ${before} return (function () { ${vm(input)} })(); })(${v})`;
const WAYS = {
  'as it was given': [inner('', 'x'), false],
  'after a calculation': [inner('var y = x ^ 85;', 'y'), true],
  'after a choice': [inner('var y = x > 5000 ? 5077 : 3;', 'y'), true],
  'in a field that is set later': [inner('var o = { n: 1 }; o.n = x;', 'o.n'), true],
  'in a global variable': [inner('globalThis.kept = x;', 'globalThis.kept'), true],
};
for (const [name, [script, isOpen]] of Object.entries(WAYS)) {
  test(
    `the program has a parameter when the VM takes its input ${name}`,
    { skip, ...(isOpen && { todo: 'finding 75' }) },
    async () => {
      const [records] = await traceOf(script(5077));
      const { chosen } = await chooseVm(records, resultOf);
      assert.ok(chosen);
      const { code, params } = decompile(chosen.lifted, chosen.explained);
      assert.equal(params.length, 1, code);
    },
  );
}
