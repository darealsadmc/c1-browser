// What concat(), slice() or map() gives is a list of its own. What is written into the lists it was made of comes before
// it, also when an entry with the same number is read from it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (does) => (x) => `(function (x) {
  const c = [1, 5, 2, 3, 1, 9, 2, 3, 1, 2, 2, 5, 3, 1, 12, 2, 5, 4], s = [];
  let p = 0, h = x;
  while (true) switch (c[p++]) {
    case 1: s.push(c[p++]); break;
    case 2: { const b = s.pop(), a = h; ${does} break; }
    case 3: h = h * 7 | 0; break;
    case 5: h = h ^ 85; break;
    case 4: return h;
  }
})(${x})`;
const FORMS = {
  'concat() of two lists': 'const l = [b, 7].concat([a]); h = l[0] * 1000 + l[2];',
  'all entries of concat()': 'const l = [7, b].concat([4, a]); h = l[0] * 1000 + l[2] * 10 + l[1] + l[3];',
  'slice()': 'const l = [a, b, 7].slice(0, 2); h = l[0] * 3 + l[1];',
  'split()': "const l = (a + ',' + b).split(','); h = l[0] * 3 + +l[1];",
  'written into afterwards': 'const l = [b, 7].concat([a]); l[0] = 3; h = l[0] * 1000 + l[2];',
};
for (const [name, does] of Object.entries(FORMS))
  test(`a list of its own: ${name}`, { skip }, async () => {
    const make = script(does);
    const choice = await chooseVm((await traceOf(make(6)))[0], resultOf);
    const { state, why } = readingOf(choice);
    assert.match(state, /^(checked|assumed)$/, why.join('; '));
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    for (const x of [6, 0, 41, -3]) {
      const given = params.map(({ value }) => (value === 6 ? x : value));
      assert.equal((0, eval)(`(${code})`)(...given), (0, eval)(make(x)), `${x}\n${code}`);
    }
  });
