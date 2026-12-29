// A loop over a state with a constant calculation in one of its blocks: the clean-up may leave it, but not fail on it.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

const flat = (init, state, first) => `(function () {
  var a, i = 0, ${init};
  while (true) {
    switch (${state}) {
      case 1: a = ${first}; ${state} = 2; break;
      case 2: ${state} = i++ < 3 ? 2 : 3; break;
      case 3: return a + ':' + i;
    }
  }
})()`;
for (const [name, script] of Object.entries({
  'a number and a comparison': flat('s = 1', 's', '1 < 2'),
  'a list and a comparison': flat('s = [1]', 's[0]', '1 < 2'),
  'an object and a comparison': flat('s = { n: 1 }', 's.n', '1 < 2'),
  'a number and a sum': flat('s = 1', 's', '2 + 3'),
}))
  test(`a flattened loop gives the same after a clean-up: ${name}`, async () => {
    const { code } = await deobfuscate(script);
    assert.equal(vm.runInNewContext(code, {}, { timeout: 1000 }), vm.runInNewContext(script, {}, { timeout: 1000 }));
  });
