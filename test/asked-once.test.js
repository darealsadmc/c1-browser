// What was the same each time it was recorded does not have to be the same for another input. A program that is called
// `checked` gives the right result for it, or stops and says that nobody recorded this way.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { findDispatch } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const LIST = [3, 14, 15, 92, 65, 35, 89, 79, 32, 38, 46];
// `x` is the input. `k` moves up and down and finds entries of a list, and `s` is a
// stack with `q` as its height.
const script = (code, x, begin) => `(function (x) {
  const c = ${JSON.stringify(code)}, d = ${JSON.stringify(LIST)}, s = [];
  let p = 0, k = ${begin}, h = 77, q = -1, t = 0;
  while (true) switch (c[p++]) {
    case 0: h = Math.imul(h, 31) + d[k] | 0; break;
    case 1: k += 1; break;
    case 2: k += -1; break;
    case 3: h = h ^ x[0]; break;
    case 4: t = c[p++]; if (x[1] > c[p++]) p = t; break;
    case 5: return h;
    case 6: s[++q] = c[p++]; break;
    case 7: p = c[p]; break;
    case 8: h = Math.imul(h, 31) + s[q--] | 0; break;
  }
})(${JSON.stringify(x)})`;
// Words that end with a colon are places.
function asm(text) {
  const words = text.split(' ');
  const at = new Map();
  let n = 0;
  for (const word of words) if (word.endsWith(':')) at.set(word.slice(0, -1), n);
    else n++; // prettier-ignore
  return words.filter((w) => !w.endsWith(':')).map((w) => at.get(w) ?? Number(w));
}
const PROGRAMS = {
  'a question about the input': ['4', '0 1 0 2 3 4 a 5 7 b a: 1 b: 0 3 5'],
};
const RECORDED = [[101, 2, 3], [101, 8, 3]]; // prettier-ignore
const OTHERS = [[55, 2, 3], [55, 9, 3], [55, 2, 6], [55, 9, 2], [55, 120, 3], [101, 201, 3]]; // prettier-ignore
const result = (source) => (0, eval)(source); // Our own code, see above

for (const [name, [begin, text]] of Object.entries(PROGRAMS)) {
  test(`what was the same each time is not taken for proven: ${name}`, { skip }, async () => {
    const code = asm(text);
    for (const recorded of RECORDED) {
      const source = script(code, recorded, begin);
      const [first] = await traceOf(source);
      // The second trace has a copy of the program, which shows what no step reached.
      const [records] = await traceOf(source, findDispatch(first).fetch);
      const choice = await chooseVm(records, resultOf);
      assert.equal(readingOf(choice).state, 'checked');
      const { lifted, explained } = choice.chosen;
      const made = decompile(lifted, explained);
      const stop = (why) => {
        throw Object.assign(new Error(why), { isStop: true });
      };
      const program = new Function('stopped', 'unexplained', `return ${made.code}`)(stop, stop);
      const valueFor = (x) => ({ name: q, value: v }) => {
        if (v?.what === 'Array') return /^s/.test(q) ? [] : [...LIST];
        const n = recorded.indexOf(v);
        return n === 2 && begin !== 'x[2]' ? v : n < 0 ? v : x[n];
      }; // prettier-ignore
      let right = 0;
      for (const x of [recorded, ...OTHERS]) {
        const expected = result(script(code, x, begin));
        try {
          const said = program(...made.params.map(valueFor(x)));
          assert.equal(said, expected, `recorded with ${recorded}, tried with ${x}\n${made.code}`);
          right++;
        } catch (error) {
          if (!error.isStop) throw error;
        }
      }
      assert.ok(right > 1, made.code);
    }
  });
}
