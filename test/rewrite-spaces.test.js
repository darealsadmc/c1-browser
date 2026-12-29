// What the clean-up puts in the place of a part of a script may not grow together with the word beside it.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

// Code, what the readable code has to hold, and an expression with its value.
const CASES = [
  [
    'a = { get["b"]() { return 1 }, async["c"]() {} };',
    ['get b()', 'async c()'],
    '[a.b, typeof a.c]',
    '[1,"function"]',
  ],
  [
    'a = class { static["b"]() { return 1 } static get["c"]() { return 2 } };',
    ['static b()', 'static get c()'],
    '[a.b(), a.c]',
    '[1,2]',
  ],
  [
    'a = function (x) { if (x == 1) return!0; return!1 };',
    ['return true;', 'return false;'],
    '[a(1), a(2)]',
    '[true,false]',
  ],
  ['a = function (x) { try { throw!0 } catch (e) { return e } };', ['throw true;'], 'a()', 'true'],
  ['a = function* () { yield!0 };', ['yield true;'], '[...a()]', '[true]'],
  ['a = function (x) { switch (x) { case!0: return"a"+"b" } };', ['case true:', "return 'ab';"], 'a(true)', '"ab"'],
  ['a = function (x) { return(!0)in x };', ['return true in x;'], 'a({ true: 1 })', 'true'],
  ['a = function (x) { return!0+x };', ['return true + x;'], 'a(1)', '2'],
  ['a = function (x) { return typeof!0 + x };', ["return 'boolean' + x;"], 'a(1)', '"boolean1"'],
  ['a = function (x) { return"\\x61"in x };', ["return 'a' in x;"], 'a({ a: 1 })', 'true'],
  ['a = []; for (var k of[1+1])a.push(k); for (k in!0)a.push(k);', ['of [2]', 'in true)'], 'a', '[2]'],
  ['a = function (x) { return\u0020!1||x };', ['return x;'], 'a(3)', '3'],
];
for (const [code, held, asked, value] of CASES)
  for (const isAlone of [false, true])
    test(`${code} ${isAlone ? 'alone' : ''}`, async () => {
      const { code: made, notes } = await deobfuscate(code, { isAlone });
      assert.deepEqual(notes.filter((n) => /the step/.test(n)), []); // prettier-ignore
      for (const x of held) assert.ok(made.includes(x), `${x} is not in ${made}`);
      for (const x of [code, made]) assert.equal(JSON.stringify(vm.runInNewContext(`${x}\n;${asked}`)), value);
    });

test('nothing else gets a space, and a template least of all', async () => {
  const code = 'a = `x${!0}y`; b = [!0,!1]; c = -(1+2)+`${1+1}${b}z$${a}`; d = (!0)+1;';
  const { code: made } = await deobfuscate(code);
  const all = (x) => JSON.stringify(vm.runInNewContext(`${x}\n;[a, b, c, d]`));
  assert.equal(all(made), all(code));
  assert.doesNotMatch(made, / {2}\S| [,;)\]}]$/m);
});
