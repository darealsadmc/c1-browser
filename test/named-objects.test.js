// Objects of the language that a handler names itself, such as Math. Nothing is taken for granted then. It is when the
// interpreter got the object from outside, because that can be another one the next time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const RECORDED = [[5, 12, 7, 30], 6, 11];
const OTHERS = [
  [[1, 2, 3, 9], 2, 0],
  [[8], 7, 9],
];
const FORMS = {
  'Math.max()': ['r[t] = Math.max(...x) + y;', ''],
  'Math.imul() and a text': ['r[t] = Math.imul(x[0], y) + String(y);', ''],
  'Object.keys()': ['const o = { a: y }; r[t] = Object.keys(o).length + y;', ''],
  'JSON.stringify()': ['r[t] = JSON.stringify([x[1], y]);', ''],
  'Math in a variable of the interpreter': ['r[t] = m.max(y, x[0]);', 'const m = Math;'],
};
for (const [name, [body, own]] of Object.entries(FORMS))
  for (const [kind, scriptOf] of Object.entries(KINDS))
    test(`an object that the code names, ${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(body, own);
      const found = await read(source, RECORDED);
      assert.equal(found.state, 'checked', found.why?.join('; '));
      for (const inputs of [RECORDED, ...OTHERS])
        assert.equal(runs(found, inputs, RECORDED), answer(source, inputs), JSON.stringify(inputs));
    });
for (const [kind, scriptOf] of Object.entries(KINDS))
  test(`an object that hangs on the input is not certain, ${kind}`, { skip }, async () => {
    const inner = scriptOf('r[t] = d.max(y, x[0]);', '');
    const other = '{ max: (a, b) => a - b }';
    const { state, why } = await read(`((a, b) => ${inner}(a, b, [Math, ${other}][b % 2]))`, RECORDED);
    assert.notEqual(state, 'checked', why?.join('; '));
  });
