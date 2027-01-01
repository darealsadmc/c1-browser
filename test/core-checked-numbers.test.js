// An interpreter that looks at each number where it reads it: whether it is too large, whether it has a sign, which
// other number stands for it. That picks nothing, and the comparisons behind it do.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const skip = noHook || noCore;
// r0 = (r0 + 7) * 31, eight times
const CODE = [1, 0, 2, 7, 3, 2, 31, 4, 5, 0, 6, 0, 7];
const BODIES = [
  'S.push(R[next()])',
  'S.push(next())',
  'S.push(S.pop() + S.pop() | 0)',
  'S.push(Math.imul(S.pop(), S.pop()))',
  'R[next()] = S.pop()',
  'const to = next(); if (--n) p = to',
  'out = R[0]',
];
const ORDER = [0, 4, 5, 6, 7, 1, 2, 3]; // The opcode that each number of the program stands for
const scriptOf = (read, code = CODE) => `globalThis.INPUT = [5]; (function (x) {
  const C = ${JSON.stringify(code)}, T = ${JSON.stringify(ORDER)}, S = [], R = [x]; let p = 0, n = 8, out;
  const next = () => { ${read} };
  while (out === undefined) { const o = next();
    ${BODIES.map((body, at) => `if (o === ${at + 1}) { ${body} }`).join(' else ')} }
  return out; })(INPUT[0]);`;
const READS = {
  'a limit': 'const b = C[p++]; return b < 255 ? b : 0;',
  'a number that ends it': 'const b = C[p++]; if (b === 255) return 0; return b;',
  'an error for what is too large': "const b = C[p++]; if (b > 200) throw new Error('bad'); return b;",
  'a sign': 'const b = C[p++]; return b > 127 ? b - 256 : b;',
  'several questions': 'const b = C[p++]; if (b === 99) return 1; if (b === 98) return 2; return b > 200 ? 0 : b;',
  'a mask': 'return C[p++] & 255;',
  'a type': "const b = C[p++]; if (typeof b !== 'number') throw new Error('bad'); return b;",
  'the end of the list': 'return p < C.length ? C[p++] : 7;',
};
const isChecked = async (script, times) => {
  const [records] = await traceOf(script);
  const { state, why, trial, candidates } = (await vmOf(records)).reading;
  assert.equal(state, 'checked', why.join('; '));
  assert.equal(trial.same, trial.tried);
  assert.ok(trial.answers > 10, `${trial.answers} answers`);
  const taken = candidates.filter((one) => !one.dropped);
  assert.deepEqual(taken.map((one) => [one.kind, one.times]), [['compare', times]]); // prettier-ignore
};
for (const [name, read] of Object.entries(READS))
  test(`${name} where a number is read picks nothing`, { skip, timeout: 120_000 }, () => isChecked(scriptOf(read), 57));

test('a table says which opcode a number is', { skip, timeout: 120_000 }, () => {
  const code = CODE.map((n, at) => ([1, 3, 6, 9, 11].includes(at) ? n : ORDER.indexOf(n)));
  const read = 'const b = C[p++]; if (b > 200) return 0; return b;';
  return isChecked(scriptOf(read, code).replace('const o = next();', 'const o = T[next()];'), 57);
});

// The first question of this chain never says yes, and it is no check: the others see no other numbers than it does.
test('an opcode that no program has stays the first of its chain', { skip, timeout: 120_000 }, () =>
  isChecked(scriptOf('return C[p++];').replace('if (o === 1)', 'if (o === 77) { out = 0; } else if (o === 1)'), 57),
);
