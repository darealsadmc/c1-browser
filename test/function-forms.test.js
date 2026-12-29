// A VM whose instruction for a call runs the interpreter again, inside of a function as real scripts have it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// f(x) = g(x) + 10, g(x) = x + 1
const CODE = '[0, 0, 4, 9, 1, 10, 2, 5, 5, 0, 0, 1, 1, 2, 5]';
const interpreter = (handler) => `var c = ${CODE};
  function run(p, A) {
    var s = [], t, g, n, y;
    while (true) switch (c[p++]) {
      case 0: s.push(A[c[p++]]); break;
      case 1: s.push(c[p++]); break;
      case 2: y = s.pop(); s.push(s.pop() + y); break;
      case 4: ${handler} break;
      case 5: return s.pop();
    }
  }`;
const LIST = 's.push(run(c[p++], [s.pop()]));';
const LOOP = 't = c[p++]; n = 1; g = []; while (n--) g.unshift(s.pop()); s.push(run(t, g));';
const outside = (handler) => (x) => `${interpreter(handler)} run(0, [${x}])`;
const inside = (handler) => (x) => `(function (x) { ${interpreter(handler)} return run(0, [x]); })(${x})`;

for (const [name, script, isOpen] of [
  ['at the top of the script', outside(LIST), false],
  ['inside of a function', inside(LIST), true],
  ['with arguments that a loop collects', outside(LOOP), true],
])
  test(
    `functions that run the interpreter again: ${name}`,
    { skip, ...(isOpen && { todo: 'Functions of the VM' }) },
    async () => {
      assert.equal(vm.runInNewContext(script(6)), 17);
      const [records] = await traceOf(script(6));
      const choice = await chooseVm(records, resultOf);
      assert.ok(choice.chosen);
      const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
      assert.equal(readingOf(choice).state, 'checked', code);
    },
  );
