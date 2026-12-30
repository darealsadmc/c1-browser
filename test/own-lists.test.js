// Lists that an instruction makes for itself, and what the functions of the language do to them. They are as long for
// every input, so each entry is followed to where it goes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const SEEN = 5;
const OTHERS = [6, 0, -3, 70000];
const PROGRAM = 'in lit 4 own mul in own add lit 7 own add in add';
// `own` takes two values off the stack as `a` and `b`, and puts one back.
const script = (own) => (x) => `(function (inp) {
  const st = [], W = ${JSON.stringify(PROGRAM)}.split(' ');
  let at = 0;
  const T = {
    in() { st.push(inp); }, lit() { st.push(+W[at++]); },
    add() { const q = st.pop(); st.push(st.pop() + q | 0); }, mul() { const q = st.pop(); st.push(Math.imul(st.pop(), q)); },
    own() { const b = st.length > 1 ? st.pop() : 1, a = st.pop(), l = []; ${own}; st.push(l.reduce ? sum(l) : l); st.push(b); },
  };
  function sum(l) { let s = l.length, n = 0; while (n < l.length) s = s * 31 + l[n++] | 0; return s; }
  while (at < W.length) T[W[at++]]();
  return st[st.length - 1];
})(${x})`;
const held = async (own) => {
  const make = script(own);
  const choice = await chooseVm((await traceOf(make(SEEN)))[0], resultOf);
  const { state, why } = readingOf(choice);
  const { code, params } = choice.chosen ? decompile(choice.chosen.lifted, choice.chosen.explained) : { code: '' };
  const wrong = [SEEN, ...OTHERS].filter((x) => {
    if (state !== 'checked') return false;
    const given = params.map(({ value }) => (value === SEEN ? x : value));
    return !Object.is(runInNewContext(`(${code})(...given)`, { given }), runInNewContext(make(x)));
  });
  return { state, why: why.join('; '), code, wrong };
};

const FORMS = {
  'shift() and pop()': 'l.push(a); l.push(b); const y = l.shift(); l.push(y - l.pop())',
  'shift() of an empty list': 'const y = l.shift(); l.push(y === undefined ? a : 0)',
  'unshift()': 'l.push(a); l.unshift(b, 3); l[1] = l[1] + l.unshift()',
  'reverse()': 'l.push(a, b, 3); l.reverse(); l[0] = l[0] * l[2]',
  'fill()': 'l.push(a, b, 3); l.fill(a - b, 1, 3)',
  'fill() of all of it': 'l.push(a, b); l.fill(7)',
  'splice() from the front': 'l.push(a, b, 3); const y = l.splice(0, 1); l.push(y[0] + 1)',
  'splice() that puts in more': 'l.push(a, b, 3); l.splice(1, 1, 8, a, b)',
};
for (const [name, own] of Object.entries(FORMS))
  test(`a list of the instruction itself: ${name}`, { skip }, async () => {
    const { state, why, code, wrong } = await held(own);
    assert.equal(state, 'checked', `${why}\n${code}`);
    assert.deepEqual(wrong, [], code);
  });

// Numbers that look random and are the same each time.
const dice = (seed) => (most) => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return Math.floor((seed / 2 ** 32) * most);
};
for (const seed of [3, 4])
  test(`nothing wrong is checked, whatever is called one after another, ${seed}`, { skip }, async () => {
    const die = dice(seed);
    const v = () => ['a', 'b', 'a - b', `${die(9)}`][die(4)];
    const place = () => die(7) - 3;
    const CALLS = [
      () => `l.push(${v()}, ${v()})`,
      () => `l.push(${v()})`,
      () => 'l.pop()',
      () => 'l.shift()',
      () => `l.unshift(${v()})`,
      () => 'l.reverse()',
      () => `l.fill(${v()}, ${place()}, ${place()})`,
      () => `l.splice(${place()}, ${die(3)})`,
      () => `l.splice(${place()}, ${die(3)}, ${v()}, ${v()})`,
      () => `l.push(l.shift())`,
      () => `l[${die(4)}] = ${v()}`,
      () => `l.length = ${die(4)}`,
    ];
    let checked = 0;
    for (let n = 0; n < 24; n++) {
      const own = Array.from({ length: 2 + die(5) }, () => CALLS[die(CALLS.length)]()).join('; ');
      const { state, wrong, code } = await held(own);
      assert.deepEqual(wrong, [], `${own}\n${code}`);
      if (state === 'checked') checked++;
    }
    assert.ok(checked >= 12, `${checked} of 24 are checked`);
  });
