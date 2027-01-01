// A variable of the interpreter that an instruction sets before it reads it. In the code of the program there is a way
// on which nothing was set, and only code that never ran goes there: nobody knows what is in it then.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const skip = noHook || noCore;
// 1 pushes a register, 2 puts into one, 3 multiplies, 4 pushes a constant, 8 adds, 9 jumps while a register counts
// down, 5 looks up an entry of F and calculates with it, in parts that a text orders, 6 returns
const CODE = [1, 0, 1, 1, 5, 1, 2, 2, 1, 2, 4, 3, 8, 1, 1, 3, 2, 2, 9, 3, 8, 1, 2, 1, 1, 5, 0, 6];
const scriptOf = (outside, inside) => `globalThis.INPUT = [5, 7];
(function (x, y) { const C = ${JSON.stringify(CODE)}, F = [[0, 2, 3], [0, 2, 11]], S = [], R = [x, y, 0, 8]; ${outside}
  function run(p) { ${inside}
    for (;;) switch (C[p++]) {
      case 1: S.push(R[C[p++]]); break; case 2: R[C[p++]] = S.pop(); break;
      case 3: S.push(Math.imul(S.pop(), S.pop())); break; case 4: S.push(C[p++]); break;
      case 8: S.push(S.pop() + S.pop() | 0); break;
      case 9: { const at = C[p++], to = C[p++]; if (--R[at]) p = to; break; }
      case 5: { const which = C[p++], order = '1|0|3|2'.split('|'); let i = 0;
        for (;;) { switch (order[i++]) {
            case '0': count = entry[1]; continue;
            case '1': entry = F[which]; continue;
            case '2': S.push(count + k * entry[2] + given | 0); continue;
            case '3': given = S.pop(); k = S.pop(); continue;
          } break; } break; }
      case 6: return S.pop(); } }
  return run(0); })(INPUT[0], INPUT[1]);`;
const VARIABLES = 'var entry, count, given, k;';
for (const [where, outside, inside] of [
  ['of the function that runs it', '', VARIABLES],
  ['around the function that runs it', VARIABLES, ''],
])
  test(`variables ${where}`, { skip, timeout: 120_000 }, async () => {
    const [records] = await traceOf(scriptOf(outside, inside));
    const vm = await vmOf(records);
    const { state, why, trial, assumed } = vm.reading;
    assert.equal(state, 'assumed', why.join('; '));
    assert.ok(trial.same === trial.tried && trial.answers > 50, JSON.stringify(trial));
    // It says that it asks for something that nobody knows.
    assert.ok(assumed.length && assumed.every((one) => /only code that never ran reads it/.test(one)), assumed.join());
  });
