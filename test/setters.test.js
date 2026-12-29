// A VM that keeps its position behind a getter and a setter of the script. Nothing in the source calls them by name, so
// the place that stores gives the setter its value.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { Shadow, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// h = (h + 7) * 31 | 0, n times.
const PROGRAM = [1, 0, 2, 7, 3, 2, 31, 4, 5, 0, 6, 1, 7];
const answer = (h, n) => {
  do h = Math.imul(h + 7, 31);
  while (--n);
  return h;
};
const script =
  (make, at = 'o.p') =>
  (h, n) => `(function (h, n) {
  const C = [${PROGRAM}], S = [], R = [h], K = 'p', o = ${make};
  let out;
  const H = [,
    function () { S.push(R[C[${at}++]]); },
    function () { S.push(C[${at}++]); },
    function () { const b = S.pop(); S.push(S.pop() + b | 0); },
    function () { const b = S.pop(); S.push(Math.imul(S.pop(), b)); },
    function () { R[C[${at}++]] = S.pop(); },
    function () { const to = C[${at}++]; if (--n) ${at} = to - 1; },
    function () { out = R[0]; ${at} = -1; },
  ];
  while (${at} >= 0) H[C[${at}++]]();
  return out;
})(${h}, ${n})`;

const FORMS = {
  'an object': script('{ q: 0, get p() { return this.q; }, set p(v) { this.q = v; } }'),
  'a class': script('new (class { q = 0; get p() { return this.q; } set p(v) { this.q = v; } })()'),
  'a variable, not this': script('(() => { let q = 0; return { get p() { return q; }, set p(v) { q = v; } }; })()'),
  defineProperty: script('Object.defineProperty({ q: 0 }, "p", { get() { return this.q; }, set(v) { this.q = v; } })'),
  'a key out of a variable': script('{ q: 0, get p() { return this.q; }, set p(v) { this.q = v; } }', 'o[K]'),
  'a setter that changes the value': script('{ q: 9, get p() { return this.q - 9; }, set p(v) { this.q = v + 9; } }'),
  'a setter that it inherits': script('Object.create({ q: 0, get p() { return this.q; }, set p(v) { this.q = v; } })'),
};
for (const [name, make] of Object.entries(FORMS))
  test(`a position behind a getter and a setter is followed: ${name}`, { skip }, async () => {
    const [records] = await traceOf(make(5, 4));
    const choice = await chooseVm(records, resultOf);
    const { state, why } = readingOf(choice);
    assert.equal(state, 'checked', why.join('; '));
    const { chosen } = choice;
    const { opcodes, explained } = chosen.explained.score;
    assert.equal(explained, opcodes);
    assert.match(decompile(chosen.lifted, chosen.explained).code, /31/);
    assert.equal(answer(5, 4), (0, eval)(make(5, 4)));
  });

// Functions that a store runs without giving them the stored value as a setter gets it.
const OTHERS = {
  'a trap of a Proxy':
    'const o = new Proxy({}, { set(t, k, v) { t[k] = v + 1; return true; } }); let n = 5; o.p = n * 3; o.p = n * 4;',
  'a key that is made to a text': 'const o = {}, k = { toString() { return "a"; } }; let n = 5; o[k] = n * 3;',
  'a setter that calls another function':
    'const g = function (v) { return v + 1; }, o = { set p(v) { this.q = g(1); } }; let n = 5; o.p = n * 3;',
};
for (const [name, code] of Object.entries(OTHERS))
  test(`nothing wrong is passed to ${name}`, { skip }, async () => {
    const [records] = await traceOf(`(function () { ${code} return 1; })()`);
    const shadow = new Shadow(records, {});
    shadow.run(stepsOf(records));
    assert.equal(shadow.odd, 0);
  });
