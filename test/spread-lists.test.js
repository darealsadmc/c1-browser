// Lists that an instruction makes with a spread and something before or behind it. How long such a list is hangs on
// what is spread, so its length and what stands behind it must be right for inputs of other lengths as well.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const RECORDED = [[5, 12, 7, 30], 6, 11];
const OTHERS = [
  [[1, 2, 3], 2, 0],
  [[8], 7, 9],
  [[], 3, 1],
  [[4, 4, 1, 0, 2, 9], 0, 1],
];
const FORMS = {
  'push() behind a copy, then its length': 'const l = [...x]; l.push(y); r[t] = l.length + y;',
  'the length with one behind the spread': 'const q = [...x, y]; r[t] = q.length + y;',
  'the length with two behind the spread': 'const q = [...x, y, 4]; r[t] = q.length * 2;',
  'the last entry': 'const q = [...x, y]; r[t] = q[q.length - 1] + q.length;',
  'the length with one before the spread': 'const q = [y, ...x]; r[t] = q.length;',
  'the length with one on each side': 'const q = [y, ...x, 3]; r[t] = q.length + q[0];',
  'the length of two spreads': 'const q = [...x, ...x]; r[t] = q.length;',
  'a list that a loop fills': 'const q = []; for (const v of x) q.push(v + y); r[t] = q.length * 10 + y;',
};
for (const [name, body] of Object.entries(FORMS))
  for (const [kind, scriptOf] of Object.entries(KINDS))
    test(`a list with a spread, ${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(body, '');
      const vm = await read(source, RECORDED);
      assert.equal(vm.state, 'checked');
      for (const inputs of [RECORDED, ...OTHERS]) {
        let gave;
        try {
          gave = runs(vm, inputs, RECORDED);
        } catch (e) {
          // An empty list can take a way that nobody recorded.
          if (inputs !== RECORDED && /never went/.test(e.message)) continue;
          throw e;
        }
        assert.equal(gave, answer(source, inputs), JSON.stringify(inputs));
      }
    });
