// A VM that makes a handler anew each time, with a counted name. When the name gets one digit more, from a99 to a100,
// everything behind it in the source of the handler moves by one letter. It is the same handler all the same.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { behindEval } from '../bench/eval-vm.js';
import { vmOpener } from '../src/vm-recording.js';
import { skip } from './hook.js';

const CODE = `function f(s) { let h = 7; for (let i = 0; i < s.length; i++) {
  h ^= s.charCodeAt(i); h += (h << 1) + (h << 2); } return h >>> 0; }`;
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-remade-'));
test.after(() => fs.rmSync(folder, { recursive: true }));

for (const [name, text] of [
  ['up to a99', 'abcdefghij'],
  ['up to a100 and further', 'abcdefghijk'],
])
  test(`handlers that are made anew are read: names ${name}`, { skip, timeout: 60000 }, async () => {
    const { source, expected } = behindEval(CODE, { seed: 9 });
    const file = path.join(folder, `${text}.js`);
    fs.writeFileSync(file, source([text]));
    const vm = await vmOpener(null)(file);
    const { code } = vm.code(1);
    assert.equal(vm.reading.state, 'fits', code);
    assert.equal(new Function(`return (${code})`)()(text), expected([text]));
  });

// h = h * 31 + 7, xor x, nine times. Every handler is made anew right before it runs, under a number that counts on.
const BODIES = {
  1: 'r[0] = Math.imul(r[0], 31) + 7 | 0',
  2: 'r[0] = r[0] ^ r[1]',
  3: 'r[2] = r[2] - 1',
  4: 'if (r[2]) p = 0',
  5: 'out = r[0]',
};
const MAKES = {
  'its own name': '(0, eval)("(function a" + ++n + "() { " + B[op] + " })")',
  'its own name, used inside': '(0, eval)("(function a" + ++n + "() { a" + n + ".ran = 1; " + B[op] + " })")',
  'a variable in it': '(0, eval)("(function () { var a" + ++n + " = 1; " + B[op] + " })")',
  'a comment in new Function': 'new Function("/* " + ++n + " */" + B[op])',
};
const remade = (make, from) => `var n = ${from}, B = ${JSON.stringify(BODIES)}, H = {}, out;
  var C = [1, 2, 1, 3, 4, 5], r = [1, 5, 9], p = 0;
  (function () { while (out === undefined) { const op = C[p++]; H[op] = ${make}; H[op](); } return out; })()`;
for (const [what, make] of Object.entries(MAKES))
  test(`a number that gets a digit more is no other handler: ${what}`, { skip, timeout: 60000 }, async () => {
    let expected = 1;
    for (let k = 0; k < 9; k++) expected = Math.imul(Math.imul(expected, 31) + 7 ^ 5, 31) + 7 | 0; // prettier-ignore
    for (const from of [500, 95, 9995]) {
      const file = path.join(folder, `${Object.keys(MAKES).indexOf(what)}-${from}.js`);
      fs.writeFileSync(file, remade(make, from));
      const vm = await vmOpener(null)(file);
      assert.deepEqual([vm.explained.score.opcodes, vm.explained.score.explained], [5, 5]);
      assert.equal(vm.reading.state, 'fits');
      assert.equal(vm.reading.detail, String(expected));
    }
  });
