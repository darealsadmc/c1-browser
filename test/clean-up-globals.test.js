// What a script declares with var at its top is there for every other script of the page. Whether one of them reads it
// cannot be seen in the script itself, so it has to stay, as functions that nothing calls do.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

for (const [name, first, second, todo] of [
  ['an object', 'var config = { a: 1, b: 2 }; seen(config.a);', 'seen(config.b);', true],
  ['a list', 'var names = ["a", "b"]; seen(names[0]);', 'seen(names[1]);', true],
  ['functions in an object', 'var ops = { add: function (a, b) { return a + b; } }; seen(ops.add(1, 2));', 'seen(ops.add(3, 4));', true], // prettier-ignore
  ['a function', 'function add(a, b) { return a + b; }', 'seen(add(1, 2));', false],
])
  test(`another script still finds ${name}`, { todo: todo && 'Opaque constant folding' }, async () => {
    const run = (code) => {
      const said = [];
      const context = vm.createContext({ seen: (x) => said.push(x) });
      vm.runInContext(code, context);
      vm.runInContext(second, context);
      return said;
    };
    const { code } = await deobfuscate(first);
    assert.deepEqual(run(code), run(first), code);
  });
