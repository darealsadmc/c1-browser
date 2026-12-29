// A value in a flattened block that is one of two things, `a = 1 < 2` or `a = s == 1 ? f(1) : f(2)`: the loop is
// opened by writing one of the two, and the code has to give the same as before.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

const END = 'case 2: return a;';
const BLOCKS = {
  'a comparison that is known': `case 1: a = 1 < 2; s = 2; break; ${END}`,
  'the same in the last block': 'case 1: s = 2; break; case 2: a = 1 < 2; return a;',
  'a value turned around': `case 1: a = !0; s = 2; break; ${END}`,
  'calls chosen by the state': `case 1: a = s == 1 ? f(1) : f(2); s = 2; break; ${END}`,
  'such a choice inside of a sum': `case 1: a = 3 + (s == 1 ? f(1) : f(2)); s = 2; break; ${END}`,
  'a comparison behind the next state': `case 1: a = (s = 2, x < 1); break; ${END}`,
  'the same as an argument': `case 1: a = f((s = 2, x < 1)); break; ${END}`,
  'two next states': `case 1: a = x > 1 ? (s = 2, 7) : (s = 3, 8); break; ${END} case 3: return a + 'three';`,
  'the same inside of a sum': `case 1: a = 1 + (x > 1 ? (s = 2, 7) : (s = 3, 8)); break; ${END} case 3: return a + 'three';`,
  'and with or, not known': `case 1: a = x > 1 && 5 || 7; s = 2; break; ${END}`,
  'and with or, about the state': `case 1: a = s > 0 && 5 || f(7); s = 2; break; ${END}`,
  'two choices in one list': `case 1: a = [s == 1 ? f(1) : 2, !s]; s = 2; break; case 2: return a.join();`,
  'a condition behind an assignment': `case 1: a = (s = 2, x = 1, x > 4 ? 7 : 8); break; ${END}`,
  'the same one level further in': `case 1: a = (s = 2, (x = 1, (x > 4 ? 7 : 8))); break; ${END}`,
  'a condition behind a call': `case 1: a = f(x = 9) + (s = 2, x > 4 ? 7 : 8); break; ${END}`,
  'a condition that writes what was read': `case 1: a = x + ((x = 3) ? 1 : 2) + (s = 2, x); break; ${END}`,
  'a next state behind an assignment': `case 1: s = (x = x + 4, x > 4 ? 2 : 3); break; ${END.replace('a;', 'x;')} case 3: return -x;`,
  'a sum that reads itself first': `case 1: a = 5; a += (a = 1) ? 2 : 3; s = 2; break; ${END}`,
};
const run = (code) => String(vm.runInNewContext(code, {}, { timeout: 1000 }));

for (const [name, blocks] of Object.entries(BLOCKS))
  for (const isExpression of [true, false])
    test(`${name}${isExpression ? ', in a script that is one expression' : ''}`, async () => {
      for (const x of [0, 5]) {
        const call = `(function (x) {
  function f(y) { return y * 2; }
  var a, s = 1;
  while (true) { switch (s) { ${blocks} } }
})(${x})`;
        const script = isExpression ? call : `var result = ${call}; result;`;
        const { code, counts } = await deobfuscate(script);
        assert.equal(counts.unflattened, 1);
        assert.equal(run(code), run(script), code);
      }
    });
