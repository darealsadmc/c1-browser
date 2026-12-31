// A call that looks through a whole list, behind writes into that list in one instruction. It has to see them, also
// when it is asked for something that the writes change, such as the length.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const RECORDED = [[5, 12, 7, 30], 6, 11];
const OTHERS = [
  [[1, 2, 3, 9], 2, 0],
  [[8], 7, 9],
  [[4, 4, 1, 0, 2, 9], 0, 1],
];
const FORMS = {
  'indexOf() of the length': 'x[0] = 5 * x[1]; x.push(y); r[t] = x.indexOf(x.length);',
  'indexOf() of the length before the push': 'const n = x.length; x[y % 3] = n; x.push(y); r[t] = x.indexOf(n);',
  'includes() and the length beside it': 'x.push(y); r[t] = (x.includes(y) ? 1 : 0) + x.length;',
  'join() with the length as its text': 'x[1] = y; x.push(1); r[t] = x.join(x.length);',
  'Math.max() of all and the length': 'x[0] = y * 9; x.push(3); r[t] = Math.max(...x) + x.length;',
  'lastIndexOf() behind two pushes': 'x.push(y); x.push(y); r[t] = x.lastIndexOf(y) * x.length;',
  // The search comes first here and must not move behind the writes.
  'indexOf() before the writes': 'const n = x.indexOf(x.length + 1); x[0] = y; x.push(y); r[t] = n;',
};
// A write behind the end makes a list longer, and the length that is asked for afterwards does not know that (#486). C1
// says that such a program differs.
const GAPS = new Set(['join() with the length as its text', 'Math.max() of all and the length']);
for (const [name, body] of Object.entries(FORMS))
  for (const [kind, scriptOf] of Object.entries(KINDS))
    test(`a search in a list that was written to, ${kind}: ${name}`, { skip, todo: GAPS.has(name) }, async () => {
      const source = scriptOf(body, '');
      const found = await read(source, RECORDED);
      assert.equal(found.state, 'checked');
      for (const inputs of [RECORDED, ...OTHERS])
        assert.equal(runs(found, inputs, RECORDED), answer(source, inputs), JSON.stringify(inputs));
    });
