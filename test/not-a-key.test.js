// A variable that only gets numbers of the program is no key: which number it holds depends on the way the program
// took. Taken for one, it was left out, and its recorded number stood in a program that was said to be right.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { scriptOf } from '../src/peel.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// `m` is the variable, `h` what comes out, `k` counts the entries of the input.
const script = (code, x) => `(function (x) {
  const c = ${JSON.stringify(code)}, n = x.length; let p = 0, m = 0, k = 0, h = 77, t = 0;
  while (true) switch (c[p++]) {
    case 0: m = c[p++]; break;
    case 1: t = x[k] & 1; if (t) p = c[p]; else p++; break;
    case 2: p = c[p]; break;
    case 3: h = Math.imul(h, 31) + (m ^ c[p++]) | 0; break;
    case 4: k++; if (k < n) p = c[p]; else p++; break;
    case 5: return h;
    case 6: m = m + c[p++] & 255; break;
    case 7: h = h ^ x[k]; break;
    case 8: if (m > c[p++]) p = c[p]; else p++; break;
    case 9: return h + (m ^ c[p++]);
    case 10: t = c[p++]; if (x[k] & 2) p = t; break;
  }
})(${JSON.stringify(x)})`;
const PROGRAMS = {
  'chosen in each round': [1, 6, 0, 9, 2, 8, 0, 5, 3, 3, 7, 4, 0, 5],
  'changed in each round': [1, 6, 6, 9, 2, 8, 6, 5, 3, 3, 7, 4, 0, 5],
  'chosen in each round and used behind the loop': [1, 6, 0, 9, 2, 8, 0, 5, 7, 4, 0, 9, 3],
  'set on one way only': [1, 4, 0, 5, 7, 4, 0, 9, 3],
  'a sum that is used behind the loop': [6, 3, 7, 4, 0, 9, 1],
  'a sum that decides': [6, 60, 8, 200, 7, 7, 3, 1, 4, 0, 5],
  // No recorded entry goes from address 10 to address 16, where `m` always was 9.
  'joined by a way that never ran': [
    0, 1, 1, 8, 0, 9, 2, 16, 0, 5, 10, 16, 0, 1, 2, 20, 3, 3, 0, 1, 10, 23, 7, 4, 2, 5,
  ],
};
const lists = (text) => text.split(' | ').map((list) => list.split(' ').map(Number));
const RECORDED = lists('3 5 7 9 | 3 5 7 9 11 4 13 15 | 3 5 7 9 11 13 4 | 2 3 4 5 6 7');
const NOT_JOINED = lists('2 5 4 1 6 9 4 | 4 5 2 9 2'); // No odd entry has the second bit
const OTHERS = lists('1 1 | 2 2 2 | 1 2 3 4 | 4 3 2 1 8 | 6 6 7 7 1 2 3 | 9 | 8 | 1 3 5 7 9 2');
const run = (source) => (0, eval)(source); // Our own code, see above

// The program shown is called with a list it fills and with the length of that list.
function withInput(source, was, input) {
  const at = source.lastIndexOf('const o1 = []');
  assert.ok(at > 0, source);
  const call = source.slice(source.lastIndexOf('vm(')).replace(new RegExp(`\\b${was.length}(?=[,)])`), input.length);
  return `${source.slice(0, at)}const o1 = ${JSON.stringify(input)};\n${call}`;
}

for (const [name, code] of Object.entries(PROGRAMS)) {
  test(`a variable that only gets numbers of the program: ${name}`, { skip }, async () => {
    for (const recorded of name.startsWith('joined') ? NOT_JOINED : RECORDED) {
      const [records] = await traceOf(script(code, recorded));
      const choice = await chooseVm(records, resultOf);
      assert.equal(readingOf(choice).state, 'checked');
      const { lifted, explained } = choice.chosen;
      const { source } = scriptOf(decompile(lifted, explained), lifted.globals);
      let right = 0;
      for (const input of OTHERS) {
        let said;
        try {
          said = run(withInput(source, recorded, input));
        } catch (error) {
          // A way that was not recorded, which is said and not guessed.
          assert.match(error.message, /never |not explained/);
          continue;
        }
        assert.equal(said, run(script(code, input)), `recorded with ${recorded}, tried with ${input}`);
        right++;
      }
      assert.ok(right > 0);
    }
  });
}
