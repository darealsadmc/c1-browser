// A decompiled program has the recorded values as defaults. Called with `undefined` it still takes what it was given.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { headingOf, withoutDefaults } from '../src/program-heading.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (handler, x) => `(function (x) {
  const c = [1, 3, 2, 3, 6, 2, 1, 4, 3, 2, 4];
  let p = 0, h = 7, n = 0;
  while (true) switch (c[p++]) {
    case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
    case 2: ${handler}; break;
    case 3: n++; h = h * 3 | 0; if (n < 4) p = c[p] < 5 ? 2 : 6; else p++; break;
    case 4: return h;
  }
})(${x})`;
const run = (source) => (0, eval)(source); // Our own code, see above
const HANDLERS = { 'a question': 'h = h * 3 + (x === undefined ? 1 : x) | 0', 'a calculation': 'h = h ^ x', 'a text': 'h = h * 3 + String(x).length | 0' }; // prettier-ignore

for (const [name, handler] of Object.entries(HANDLERS))
  test(`undefined is an input like any other: ${name}`, { skip }, async () => {
    const choice = await chooseVm((await traceOf(script(handler, 9)))[0], resultOf);
    assert.equal(readingOf(choice).state, 'checked');
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    const stop = () => {
      throw new Error('stopped');
    };
    const vm = new Function('stopped', `return ${code}`)(stop);
    const at = params.findIndex(({ value }) => value === 9);
    const given = (x) => params.map(({ value }, n) => (n === at ? x : value));
    assert.equal(vm(), run(script(handler, 9)), 'nothing is given: what was recorded');
    assert.equal(vm(...given(4)), run(script(handler, 4)));
    assert.equal(vm(...given(null)), run(script(handler, 'null')));
    if (name === 'a question') assert.throws(() => vm(...given(undefined)), /stopped/, code);
    else assert.equal(vm(...given(undefined)), run(script(handler, 'undefined')), code);
  });

test('the line goes with the defaults, and stands only where there are some', () => {
  const params = [{ name: 'v', value: 7 }, { name: 'r1', value: undefined }]; // prettier-ignore
  const code = [...headingOf(params, [{ text: '  // left out: 1 check' }]).map((l) => l.text), '  return v;', '}'];
  assert.equal(code.length, 5);
  assert.equal(
    withoutDefaults(code.join('\n'), params),
    'function vm(v, r1) {\n  // left out: 1 check\n  return v;\n}',
  );
  const named = code.join('\n').replace(') {', ') { // Java hashCode (possible)');
  assert.equal(withoutDefaults(named, params), withoutDefaults(code.join('\n'), params));
  assert.equal(headingOf(params.slice(1)).length, 1);
  assert.deepEqual(headingOf([]), [{ text: 'function vm() {' }]);
});
