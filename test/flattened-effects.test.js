// A condition of a flattened block that does something, where both ways come to the same block. The choice can go, but
// not what the condition does.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

const flat = (condition) => `(function (x) {
  var said = [], tap = function (v) { said.push(v); return v; }, s = 1;
  while (s !== 9) {
    switch (s) {
      case 1: s = ${condition} ? 2 : 3; break;
      case 2: s = 3; break;
      case 3: s = 9; break;
    }
  }
  return said.join() + ':' + x;
})(5)`;
const gives = (code) => {
  try {
    return vm.runInNewContext(code);
  } catch (e) {
    return e.name;
  }
};
for (const [name, condition] of [
  ['nothing', 'x > 2'],
  ['a call', 'tap(x)'],
  ['a count', 'x++'],
  ['an assignment', '(x = 7)'],
  ['a call behind &&', '(x > 1 && tap(2))'],
  ['a name that is declared nowhere', 'missing'],
  ['such a name behind !', '!missing'],
  ['the type of such a name', 'typeof missing'],
  ['a comparison that asks an object', '({ valueOf: function () { tap(3); } }) > x'],
])
  test(`what a condition does stays: ${name}`, async () => {
    const { code } = await deobfuscate(flat(condition));
    assert.equal(gives(code), gives(flat(condition)), code);
    assert.doesNotMatch(code, /switch/);
  });
