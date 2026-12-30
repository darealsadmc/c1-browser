// Properties of the script that are functions: a getter runs when one is read, a setter when one is written, and the
// trace has no call for either.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const BOTH = 'get v() { return this.n * 2; }, set v(w) { this.n = w + 1; }';
const FORMS = {
  'a getter': ['r[t] = o.v + y;', 'const o = { n: 3, get v() { return this.n * 2; } };'],
  'a getter and a setter': ['o.v = y; r[t] = o.v + 1;', `const o = { n: 3, ${BOTH} };`],
  'a name that is worked out': ["o['v'] = y; r[t] = o[k] + 1;", `const k = 'v', o = { n: 3, ${BOTH} };`],
  'a variable that both of them share': [
    'o.v = y; r[t] = o.v + 1;',
    'let q = 1; const o = { get v() { return q * 2; }, set v(w) { q = w + 1; } };',
  ],
  'those of a class': ['o.v = y; r[t] = o.v + 1;', 'class K { constructor() { this.n = 4; } BOTH } const o = new K();'],
  'Object.defineProperty': [
    'r[t] = o.v + y;',
    "const o = { n: 5 }; Object.defineProperty(o, 'v', { get() { return this.n * 2; } });",
  ],
};
const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[1, 2, 3], 2, 0],
  [[8], 7, 9],
  [[4, 4], 0, 1],
];
for (const [name, [does, own]] of Object.entries(FORMS))
  for (const [kind, scriptOf] of Object.entries(KINDS))
    test(`${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(does, own.replace('BOTH', BOTH.replace('},', '}')));
      const vm = await read(source, INPUTS[0]);
      assert.equal(vm.state, 'checked');
      for (const inputs of INPUTS)
        assert.equal(runs(vm, inputs, INPUTS[0]), answer(source, inputs), `${inputs}\n${vm.made.code}`);
    });
