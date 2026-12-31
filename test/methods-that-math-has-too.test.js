// toString(), valueOf() and what else every object inherits: Math has them too, and they are no functions of Math.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { pure, UNKNOWN } from '../src/formula.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (handler) => `(function (x) {
  const c = [0, 0, 1, 5, 2, 3, 0, 1, 1, 9, 2, 3, 0, 2, 1, 2, 2, 4], s = [], r = [x, 77, 300];
  let p = 0, out = '';
  const H = [
    () => { s.push(r[c[p++]]); }, () => { s.push(c[p++]); },
    () => { const b = s.pop(), a = s.pop(); ${handler} }, () => { out += '/' + s.pop(); },
  ];
  while (c[p] !== 4) H[c[p++]]();
  return out + s.pop();
})(6)`;
const FORMS = {
  'toString() of a number': 's.push(a.toString() + b);',
  'toString() to a base': 's.push((a + b).toString(16));',
  'toString() of a base that is worked out': 's.push(a.toString(b + 10));',
  'valueOf()': 's.push((a * b).valueOf() + 1);',
  'toFixed()': 's.push((a / b).toFixed(2));',
};
for (const [name, handler] of Object.entries(FORMS))
  test(`written on what it was called on: ${name}`, { skip }, async () => {
    const choice = await chooseVm((await traceOf(script(handler)))[0], resultOf);
    const { state, why } = readingOf(choice);
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    assert.equal(state, 'checked', `${why.join('; ')}\n${code}`);
    assert.doesNotMatch(code, /Math/);
  });
test('nothing is worked out with what Math inherits', () => {
  for (const name of ['toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'toLocaleString'])
    assert.equal(pure(name, 5, []), UNKNOWN);
  assert.equal(pure('abs', undefined, [-3]), 3);
});
