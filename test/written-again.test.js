// A write of what is there already does something where nothing was there: it makes a list longer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const FORMS = {
  always: 'x[2] = x[2]; r[t] = x.length + y;',
  'on one way': 'if (y > x.length) x[2] = x[2]; r[t] = x.length * y;',
  'in front of a loop': 'x[2] = x[2]; for (const v of x.slice()) x[0] = x[0] + v; r[t] = x.length + y;',
  'as a name': "const o = { b: y }; o.a = o.a; r[t] = 'a' in o ? Object.keys(o).length * y : 0;",
  'through a variable': 'const v = x[2]; x[2] = v; r[t] = x.length + y;',
};
const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[], 2, 5],
  [[8], 7, 9],
  [[1, 2, 3], 9, 7],
];
for (const [kind, make] of Object.entries(KINDS))
  for (const [name, body] of Object.entries(FORMS)) {
    test(`an entry that is written with itself, ${name} (${kind})`, { skip }, async () => {
      const source = make(body, '');
      const vm = await read(source, INPUTS[0]);
      assert.equal(vm.state, 'checked', String(vm.why));
      for (const inputs of INPUTS) assert.equal(runs(vm, inputs, INPUTS[0]), answer(source, inputs), vm.made.code);
    });
  }
