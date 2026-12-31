// `k++` is `+k + 1` where an input can be in `k`, however it got there: through a list that a built-in function turned
// round, a closure, a generator. A text of digits shows the difference: '7' + 1 is '71'.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext as run } from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { lift } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';
import { LONG_PATHS, PATHS, programOf } from './input-paths.js';

const WAYS = {
  ...PATHS,
  ...LONG_PATHS,
  'two entries that change places': '(() => { var l = [x, 0], t = l[0]; l[0] = l[1]; l[1] = t; return l[1]; })()',
  'two fields that change places': '(() => { var l = { a: x, b: 0 }, t = l.a; l.a = l.b; l.b = t; return l.b; })()',
};
// These hand on a number that a typed array made, or give what holds it an own number first.
const NUMBERS = new Set(['two views of one buffer']);

// The VM gives back what it counted. `value`: what it reads of its input.
const counting = (path, input, value = 'input[0]') =>
  programOf(path, 'counter', true)
    .replace('case 9: return out;', 'case 9: return k;')
    .replace('r[4] = input[0]', () => `r[4] = ${value}`)
    .replace('([7, 8], ', () => `(${JSON.stringify(input)}, `);
async function read(source) {
  const choice = await chooseVm((await traceOf(source))[0], resultOf);
  const { state } = readingOf(choice);
  return { state, ...decompile(choice.chosen.lifted, choice.chosen.explained) };
}

for (const [name, path] of Object.entries(WAYS))
  test(`what is counted can be a text after: ${name}`, { skip }, async () => {
    const { steps } = lift((await traceOf(programOf(path, 'counter', true)))[0]);
    // The counter is added to by 8, and only there.
    const effects = steps.filter((s) => s.opcode === 8).flatMap((s) => s.stretches.flatMap((t) => t.effects));
    const sums = effects.map(({ f }) => f).filter((f) => f[0] === '+');
    assert.ok(sums.length > 0);
    if (!NUMBERS.has(name)) for (const [, k] of sums) assert.equal(k[0], 'number');
  });

const SHOWN = ['a variable of a closure', 'a list that is turned round', 'a list that is filled'].concat([
  'a list that loses its first',
  'a list that is cut',
  'a list that is sorted',
  'two entries that change places',
]);
for (const name of SHOWN)
  test(`it counts right for a text of digits: ${name}`, { skip }, async () => {
    const { state, code, params } = await read(counting(WAYS[name], [7, 8]));
    assert.equal(state, 'checked');
    const program = run(`(${code})`);
    for (const x of [7, 0, 2.5, '7', '12', 'ab', '', null, true]) {
      const given = params.map(({ value }) => (value === 7 ? x : value?.what ? [x, 8] : value));
      assert.equal(program(...given), run(counting(WAYS[name], [x, 8])), `${JSON.stringify(x)}\n${code}`);
    }
  });

// No trial finds an input like this one, so the formula has to be right by itself.
test('a text that only a rare input makes is counted right', { skip }, async () => {
  const value = "['' + input[0], input[0] | 0].at(-1 - ((input[1] * 7919) % 104729 === 1))";
  for (const name of ['a list that is turned round', 'a list that is filled']) {
    const { state, code } = await read(counting(WAYS[name], [7, 8], value));
    assert.equal(run(counting(WAYS[name], [7, 58124], value)), 18);
    assert.equal(run(`(${code})`)(7, 58124), 18, code);
    assert.equal(state, 'checked');
  }
});

test('a value out of a parsed text can be a text itself', { skip }, async () => {
  const value = 'JSON.parse(input[0]).k';
  const { code } = await read(counting(WAYS['a list that is turned round'], ['{"k":7}', 8], value));
  for (const [text, expected] of [
    ['{"k":"7"}', 18],
    ['{"k":9}', 20],
  ])
    assert.equal(run(`(${code})`)(text), expected, code);
});

test('one sign is enough to make a number', { skip }, async () => {
  const { code } = await read(counting(WAYS['a list that is turned round'], [7, 8]));
  assert.doesNotMatch(code, /\+\(\+/, code);
});
