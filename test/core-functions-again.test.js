// Code that a tool flattened keeps its operators in an object of small functions, and makes that object again each time
// it comes by: `const o = { less: (u, v) => base.less(u, v) }`. Each one is another object, and the same function. What
// such an instruction does is explained like that of any other.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const skip = noHook || noCore;
const CODE = [0, 3, 1, 5, 2, 8, 0, 2, 1, 3, 0, 8, 2, 6, 1, 7, 0, 1, 2, 2, 0, 5, 1, 3, 0, 6, 3];
const MADE = '{ and: (u, v) => base.and(u, v), less: (u, v) => base.less(u, v) }';
// `loop`: what stands in front of each instruction. `add`: the first handler
const scriptOf = ({ loop = '', add = 'a = a + c[p++] | 0;', list = '' }) => `globalThis.INPUT = [7];
const base = { and: (u, v) => u & v, less: (u, v) => u < v };
(function (x) { let p = 0, a = x; const c = ${JSON.stringify(CODE)}; ${list}
  while (true) { ${loop} switch (c[p++]) {
    case 0: ${add} break; case 1: a = a * c[p++] | 0; break; case 2: a ^= c[p++]; break; case 3: return a; } }
})(INPUT[0]);`;
const WAYS = {
  'at each instruction': { loop: `const o = ${MADE}; if (!o.less(p, 1000)) return 0;` },
  'twice at each instruction': {
    loop: `const o = ${MADE}; if (!o.less(p, 1000)) return 0; const q = ${MADE}; if (q.less(p, 0)) return 1;`,
  },
  'in one handler': { add: `const o = ${MADE}; a = o.and(a + c[p++], -1);` },
  'in a list that stays': {
    list: 'const made = [];',
    loop: `made[0] = ${MADE}; if (!made[0].less(p, 1000)) return 0;`,
  },
};
for (const [name, how] of Object.entries(WAYS))
  test(`functions that are made again ${name} are the same ones`, { skip, timeout: 120_000 }, async () => {
    const [records] = await traceOf(scriptOf(how));
    const vm = await vmOf(records);
    const { state, why, trial } = vm.reading;
    assert.equal(state, 'checked', why.join('; '));
    assert.equal(trial.same, trial.tried);
    assert.ok(trial.answers > 10, `${trial.answers} answers`);
    assert.doesNotMatch(programOf(vm).code, /unexplained/);
  });

// What one of them does can depend on where it was made. Then nothing may say that it is known.
test(
  'a function that another variable makes another one is not run as the first',
  { skip, timeout: 120_000 },
  async () => {
    const other = { loop: 'const k = p; const by = (u) => base.and(u, 255) + k;', add: 'a = by(a) + c[p++] | 0;' };
    const [records] = await traceOf(scriptOf(other));
    const { reading } = await vmOf(records);
    const { tried = 0, same = 0 } = reading.trial ?? {};
    assert.equal(same, tried);
    assert.notEqual(reading.state, 'differs');
  },
);
