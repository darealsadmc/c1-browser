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
for (const [name, condition, todo] of [
  ['nothing', 'x > 2', false],
  ['a call', 'tap(x)', true],
  ['a count', 'x++', true],
  ['an assignment', '(x = 7)', true],
  ['a call behind &&', '(x > 1 && tap(2))', true],
])
  test(`what a condition does stays: ${name}`, { todo: todo && 'Control-flow unflattening' }, async () => {
    const { code } = await deobfuscate(flat(condition));
    assert.equal(vm.runInNewContext(code), vm.runInNewContext(flat(condition)), code);
  });
