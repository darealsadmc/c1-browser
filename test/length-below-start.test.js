// An instruction that takes more off a list than it holds for another input, and then puts something on. The list was
// empty then, and is as long as what was put on. See #lengthOf() in src/shadow.js.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const RECORDED = [[7, 3, 2, 9], 7, 6];
const OTHERS = [
  [[7, 3, 2, 9], 4, 5],
  [[1, 3, 2, 9], 5, 4],
  [[2, 3, 2, 9], 4, 4],
  [[6, 1, 2, 9], 6, 7],
];
// x: the list that came in, y and r[2]: numbers
const BODIES = {
  'its length was set to a sum': `x.length = (y & 3) + (r[2] & 3); x.pop(); x.pop(); x.push(1); x.push(2);
    r[t] = x.length;`,
  'its length was asked for in between': `x.length = y & 3; x.pop(); x.push(1); const n = x.length;
    x.pop(); x.pop(); x.push(1); x.push(2); r[t] = n * 10 + x.length;`,
  'its length was set and asked for once': `x.length = y & 3; x.pop(); x.pop(); x.push(1); x.push(2); r[t] = x.length;`,
};
for (const [name, body] of Object.entries(BODIES))
  for (const [kind, make] of Object.entries(KINDS))
    test(`${name}, ${kind}`, { skip }, async () => {
      const source = make(body, '');
      const found = await read(source, RECORDED);
      assert.equal(found.state, 'checked', String(found.why));
      for (const inputs of OTHERS) assert.equal(runs(found, inputs, RECORDED), answer(source, inputs), found.made.code);
    });
