// A VM that keeps return addresses and frames in lists of its own, and does not run the interpreter again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const FRAMES = {
  'a list for each frame': [
    'F.push([p, A]); p = t; A = g;',
    'if (!F.length) return s.pop(); q = F.pop(); p = q[0]; A = q[1];',
  ],
  'an object for each frame': [
    'F.push({ p: p, A: A }); p = t; A = g;',
    'if (!F.length) return s.pop(); q = F.pop(); p = q.p; A = q.A;',
  ],
  'one after another in one list': [
    'F.push(p, A); p = t; A = g;',
    'if (!F.length) return s.pop(); A = F.pop(); p = F.pop();',
  ],
};
const PROGRAMS = {
  // g(a, b) = a * 3 + b, g(g(x, 1), g(x, 2))
  'calls in arguments': [0, 0, 1, 1, 4, 19, 2, 0, 0, 1, 2, 4, 19, 2, 4, 19, 2, 5, 5, 0, 0, 1, 3, 3, 0, 1, 2, 5],
  // g(n) = n ? n * g(n - 1) : 1, g(4) + x
  recursion: [1, 4, 4, 9, 1, 0, 0, 2, 5, 0, 0, 6, 25, 0, 0, 0, 0, 1, 1, 7, 4, 9, 1, 3, 5, 1, 1, 5],
};
const RESULTS = { 'calls in arguments': 77, recursion: 30 };
const script = (program, [call, back]) => `(function (x) {
  var c = ${JSON.stringify(program)};
  function run(p, A) {
    var s = [], F = [], t, g, n, y, q;
    while (true) switch (c[p++]) {
      case 0: s.push(A[c[p++]]); break;
      case 1: s.push(c[p++]); break;
      case 2: y = s.pop(); s.push(s.pop() + y); break;
      case 3: y = s.pop(); s.push(Math.imul(s.pop(), y)); break;
      case 4: t = c[p++]; n = c[p++]; g = []; while (n--) g.unshift(s.pop()); ${call} break;
      case 5: ${back} break;
      case 6: t = c[p++]; if (!s.pop()) p = t; break;
      case 7: y = s.pop(); s.push(s.pop() - y | 0); break;
    }
  }
  return run(0, [x]);
})(6)`;

for (const [frame, code] of Object.entries(FRAMES))
  for (const [name, program] of Object.entries(PROGRAMS))
    test(`${name}, with ${frame}`, { skip }, async () => {
      const source = script(program, code);
      assert.equal(vm.runInNewContext(source), RESULTS[name]);
      const [records] = await traceOf(source);
      const choice = await chooseVm(records, resultOf);
      assert.ok(choice.chosen);
      const text = decompile(choice.chosen.lifted, choice.chosen.explained).code;
      assert.equal(readingOf(choice).state, 'checked', text);
    });
