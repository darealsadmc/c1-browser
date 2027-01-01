// An instruction asks an object of a class for something that it has not: `if (frame.last) …`. The same handler
// makes functions for itself as well, as some packers write them, and nobody asked those for that name. What objects
// lack is known without them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const skip = noHook || noCore;
// 1 pushes a register, 2 makes a function of the code at an address, 3 opens a frame and puts the top of the stack
// into it, 4 multiplies with a number, 5 calls a function with the top of the stack, 6 returns, 7 adds what lies in the
// frame, 8 puts into a register
const CODE = [2, 20, 8, 1, 1, 0, 3, 4, 3, 7, 8, 2, 1, 1, 1, 2, 5, 7, 6, 0, 4, 5, 6];
const SCRIPT = `globalThis.INPUT = [5];
(function (x) { const C = ${JSON.stringify(CODE)}, R = [x, 0, 0];
  class Frame { constructor(v) { this.v = v; } sum(n) { return this.v + n | 0; } }
  function run(p, S) { let frame;
    for (;;) switch (C[p++]) {
      case 1: S.push(R[C[p++]]); break;
      case 2: { const to = C[p++]; S.push((v) => run(to, [v])); break; }
      case 3: { const own = { over: function (a, b) { return a > b + p; }, same: function (a, b) { return a === b * p; } };
        frame = new Frame(S[S.length - 1]); frame.own = own; if (frame.last) S.push(frame.last); else frame.last = 1; break; }
      case 4: S.push(Math.imul(S.pop(), C[p++])); break;
      case 5: { const v = S.pop(), f = S.pop(); S.push(f(v)); break; }
      case 6: return S.pop();
      case 7: S.push(frame.v + S.pop() | 0); break;
      case 8: R[C[p++]] = S.pop(); break; } }
  return run(0, []); })(INPUT[0]);`;

test('a name that an object lacks beside functions of its handler', { skip, timeout: 120_000 }, async () => {
  const [records] = await traceOf(SCRIPT);
  const vm = await vmOf(records);
  const { state, why, trial } = vm.reading;
  assert.ok(['checked', 'assumed'].includes(state), `${state}: ${why.join('; ')}\n${programOf(vm).code}`);
  assert.ok(trial.same === trial.tried && trial.answers > 50, JSON.stringify(trial));
});
