// A table of constant lists that an instruction looks into with a number it calculates: `const b = T[x % 3]; b[0]`.
// Which list that is changes with the input, so none of its entries may stand in the code as a constant.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const skip = noHook || noCore;
const CODE = [0, 3, 1, 5, 0, 8, 1, 2, 0, 9, 1, 7, 0, 1, 1, 2, 0, 5, 1, 3, 0, 6, 1, 9, 0, 2, 2];
const scriptOf = ({ table, look }) => `globalThis.INPUT = [70000]; ${table}
(function (x) { let p = 0, a = x; const c = ${JSON.stringify(CODE)};
  while (true) switch (c[p++]) { case 0: a = a + c[p++] | 0; break;
    case 1: { ${look} a = (b[0] * c[p++] + b[1] + a) | 0; break; } default: return a; } })(INPUT[0]);`;
const TABLE = 'const T = [[1, 2], [3, 4], [5, 6]];';
const WAYS = {
  'in the instruction': { table: TABLE, look: 'const b = T[(a >>> 1) % 3];' },
  'in a function': {
    table: `${TABLE} const parts = (n) => T[n % 3];`,
    look: 'const b = parts(a >>> 1);',
  },
  'by a name': {
    table: 'const T = { a: [1, 2], b: [3, 4], c: [5, 6] };',
    look: "const b = T['abc'[(a >>> 1) % 3]];",
  },
};
for (const [name, how] of Object.entries(WAYS))
  test(`a list that is looked up ${name} is no constant`, { skip, timeout: 120_000 }, async () => {
    const [records] = await traceOf(scriptOf(how));
    const vm = await vmOf(records);
    const { state, why, trial } = vm.reading;
    assert.equal(state, 'checked', why.join('; '));
    assert.equal(trial.same, trial.tried);
    assert.ok(trial.answers > 10, `${trial.answers} answers`);
    assert.match(programOf(vm).code, /% 3/);
  });
