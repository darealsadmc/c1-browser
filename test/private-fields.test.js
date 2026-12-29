// VMs that keep their position, their stack or their registers in private fields of a class, `#p`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { lift } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { test as testOn } from '../src/verdicts.js';
import { skip } from './hook.js';

// do { h = Math.imul(h + n, 31) } while (--n); return h
const PROGRAM = [1, 0, 2, 7, 3, 2, 31, 4, 5, 0, 6, 1, 7];
// `at` is the name of the position, `more` further fields, `list` and `stack` where these two lie.
const vm = ({ at = '#p', more = '', list = 'S', begin = '' }) => `(new (class {
  ${at} = 0; ${more}
  run(h, n) {
    const C = [${PROGRAM}], S = [], R = [h], o = this;
    let out;
    ${begin}
    const H = [,
      () => { ${list}.push(R[C[o.${at}++]]); },
      () => { ${list}.push(C[o.${at}++]); },
      () => { const b = ${list}.pop(); ${list}.push(${list}.pop() + b | 0); },
      () => { const b = ${list}.pop(); ${list}.push(Math.imul(${list}.pop(), b)); },
      () => { R[C[o.${at}++]] = ${list}.pop(); },
      () => { const to = C[o.${at}++]; if (--n) o.${at} = to - 1; },
      () => { out = R[0]; o.${at} = -1; },
    ];
    while (o.${at} >= 0) H[C[o.${at}++]]();
    return out;
  }
})()).run(5, 4)`;

const FORMS = {
  'a field without a mark': vm({ at: 'p' }),
  'the position in a private field': vm({}),
  'position and stack in private fields': vm({ more: '#s = [];', list: 'o.#s' }),
  // One object has two fields of the same name then, and the position is only one of them.
  'a class above it has a private field of the same name': vm({ begin: 'o.other(9);' }).replace(
    'class {',
    'class extends (class { #p = 100; other(n) { this.#p = n; return this.#p; } }) {',
  ),
  'an ordinary field that has the same text as its name': vm({ begin: "o['#p'] = 77;" }),
};

for (const [name, script] of Object.entries(FORMS))
  test(name, { skip }, async () => {
    const [records] = await traceOf(script);
    const choice = await chooseVm(records, resultOf);
    const { state, why } = readingOf(choice);
    assert.equal(state, 'checked', why.join('; '));
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    assert.doesNotMatch(code, /unexplained|stopped/, code);
  });

// The fields of both classes are made at one place in the code, and an object has both. As with an ordinary field, two
// runs of one object are not checked by their result, but both have to be explained.
test('a class that is made twice, above itself', { skip }, async () => {
  const twice = vm({ more: 'lower(h, n) { return super.run(h, n); }' })
    .replace(
      '(new (class {',
      '((o) => o.run(o.lower(5, 4), 3))(new (((make) => make(make(Object)))((Base) => class extends Base {',
    )
    .replace('})()).run(5, 4)', '}))())');
  const [records] = await traceOf(twice);
  const choice = await chooseVm(records, resultOf);
  const { state } = readingOf(choice);
  assert.ok(['open', 'fits', 'checked'].includes(state), state);
  const { lifted, explained } = choice.chosen;
  assert.equal(lifted.runs.length, 2);
  for (const run of [0, 1]) assert.doesNotMatch(decompile(lifted, explained, { run }).code, /unexplained|stopped/);
});

test('a second recording has the same names for the fields', { skip }, async () => {
  const script = vm({});
  const [[records], [other]] = [await traceOf(script), await traceOf(script.replace('run(5, 4)', 'run(123456, 3)'))];
  const { lifted, explained } = (await chooseVm(records, resultOf)).chosen;
  const { code } = decompile(lifted, explained, { others: [lift(other, { like: lifted })] });
  assert.doesNotMatch(code, /unexplained|stopped/, code);
  const verdicts = [...testOn(explained, lifted, [lift(other, { like: lifted })]).values()];
  assert.deepEqual(
    verdicts.filter((v) => v.refuted || v.unseen || v.open || v.unexplained),
    [],
  );
});
