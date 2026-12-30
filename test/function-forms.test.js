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
const SPLICE = 't = c[p++]; s.push(run(t, s.splice(s.length - 1, 1)));';
const outside = (handler) => (x) => `${interpreter(handler)} run(0, [${x}])`;
const inside = (handler) => (x) => `(function (x) { ${interpreter(handler)} return run(0, [x]); })(${x})`;

for (const [name, script] of [
  ['at the top of the script', outside(LIST)],
  ['inside of a function', inside(LIST)],
  ['with arguments that a loop collects', outside(LOOP)],
  ['with arguments that splice() takes off the stack', inside(SPLICE)],
])
  test(`functions that run the interpreter again: ${name}`, { skip }, async () => {
    assert.equal(vm.runInNewContext(script(6)), 17);
    const [records] = await traceOf(script(6));
    const choice = await chooseVm(records, resultOf);
    assert.ok(choice.chosen);
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    assert.equal(readingOf(choice).state, 'checked', code);
  });

// What is under the two values makes the length matter. `s.length` before the splice() and after it are two numbers.
const taken = (handler) => (x) => `(function (x) {
  var c = [1, 40, 0, 1, 3, 4, 6, 3, 2, 5], p = 0, s = [], g, n, y, t = 3;
  while (true) switch (c[p++]) {
    case 0: s.push(x); break;
    case 1: s.push(c[p++]); break;
    case 2: y = s.pop(); s.push(s.pop() + y); break;
    case 4: ${handler} break;
    case 5: return s.pop();
    case 6: n = c[p++]; if (--t) p = n; break;
  }
})(${x})`;
for (const [name, handler] of [
  ['the length after it', 'g = s.splice(s.length - 2, 2); s.push(g[0] - g[1] + s.length);'],
  ['the length before it', 'n = s.length; g = s.splice(n - 2, 2); s.push(g[0] - g[1] + n);'],
  ['an entry from before it', 'y = s[s.length - 1]; g = s.splice(s.length - 2, 2); s.push(y * 3 + g[0]);'],
  ['a way that it decides', 'g = s.splice(s.length - 2); if (g[0] > g[1]) s.push(s.length + g[0]); else s.push(g[1]);'],
])
  test(`splice() takes the end off a list: ${name}`, { skip }, async () => {
    const [records] = await traceOf(taken(handler)(6));
    const choice = await chooseVm(records, resultOf);
    assert.ok(choice.chosen);
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    assert.equal(readingOf(choice).state, 'checked', code);
  });
