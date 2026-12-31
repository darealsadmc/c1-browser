// No rule that joins, folds or prints a formula may change what it gives, whatever its inputs are: also texts,
// fractions, NaN, -0 and Infinity.
import assert from 'node:assert/strict';
import test from 'node:test';
import { condition, fold } from '../src/flow.js';
import { num, same, text } from '../src/formula.js';
import { CALC } from '../src/shadow.js';

const VALUES = [0, -0, 1, -1, 5, 0.1, 0.7, -2.5, 2 ** 31, 2 ** 53, NaN, Infinity, -Infinity, '', 'a', '5', ' ', null, undefined, true, false]; // prettier-ignore
const TWO = [
  '+',
  '+',
  '+',
  '-',
  '*',
  '/',
  '%',
  '**',
  '|',
  '^',
  '&',
  '<<',
  '>>',
  '>>>',
  '==',
  '===',
  '<',
  '>',
  '<=',
  '>=',
];
const ONE = ['neg', 'not', '!', 'bool', 'number'];

// The same numbers each time, so that a failure can be looked at.
function* random(seed) {
  for (let x = seed; ;) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    yield x >>> 8;
  }
}
function maker(seed) {
  const numbers = random(seed);
  const next = (n) => numbers.next().value % n;
  const make = (deep) => {
    const kind = next(deep > 0 ? 10 : 3);
    if (kind === 0) return ['var', 'xyz'[next(3)]];
    if (kind < 3) return num(VALUES[next(VALUES.length)]);
    if (kind < 5) return [ONE[next(ONE.length)], make(deep - 1)];
    if (kind === 5) return ['?', make(deep - 1), make(deep - 1), make(deep - 1)];
    return [TWO[next(TWO.length)], make(deep - 1), make(deep - 1)];
  };
  return { next, make };
}
const valueOf = (f, at) => {
  const [op, ...rest] = f;
  if (op === 'num') return rest[0];
  if (op === 'var') return at[rest[0]];
  if (op === '?') return valueOf(rest[0], at) ? valueOf(rest[1], at) : valueOf(rest[2], at);
  return CALC[op](...rest.map((a) => valueOf(a, at)));
};
const run = (code, { x, y, z }) => new Function('x', 'y', 'z', `return (${code});`)(x, y, z);

test('folded and printed, a formula gives what it gave', () => {
  const { next, make } = maker(1);
  for (let n = 0; n < 20_000; n++) {
    const f = make(4);
    const at = Object.fromEntries([...'xyz'].map((name) => [name, VALUES[next(VALUES.length)]]));
    const right = valueOf(f, at);
    const says = `${JSON.stringify(f)} with ${Object.values(at).map((v) => (Object.is(v, -0) ? '-0' : JSON.stringify(v) ?? String(v)))}`; // prettier-ignore
    assert.ok(Object.is(run(text(f), at), right), `${text(f)} is not ${says}`);
    const folded = fold(f);
    assert.ok(Object.is(run(text(folded), at), right), `folded to ${text(folded)}: ${says}`);
    assert.equal(!!run(text(condition(folded)), at), !!right, `asked as ${text(condition(folded))}: ${says}`);
  }
});

test('numbers that differ are not the same formula', () => {
  const all = VALUES.map((v) => num(v));
  for (const a of all) for (const b of all) assert.equal(same(a, b), a === b, `${text(a)} and ${text(b)}`);
});

test('two formulas are the same when their JSON is', () => {
  const { next, make } = maker(77);
  const ref = { what: 'Array', id: 3 };
  const dates = [new Date(0), new Date(0).toJSON(), new Date(1)]; // An object that JSON writes as a text
  const odd = [
    undefined,
    null,
    NaN,
    0,
    -0,
    '0',
    '',
    'null',
    true,
    ref,
    { ...ref },
    { id: 4 },
    [],
    [null],
    Symbol('a'),
    ...dates,
  ];
  const asJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const pairs = odd.flatMap((a) => odd.flatMap((b) => [[a, b], [['num', a], ['num', b]], [['+', a, 'x'], ['+', b, 'x']]])); // prettier-ignore
  for (let n = 0; n < 3000; n++) {
    const f = make(4);
    const g = structuredClone(f);
    pairs.push([f, structuredClone(f)], [f, make(4)], [f, f]);
    let inner = g; // One part of it is another one
    while (Array.isArray(inner.at(-1)) && next(3)) inner = inner.at(-1);
    inner[inner.length - 1] = odd[next(odd.length)];
    pairs.push([f, g], [f, f.slice(0, -1)]);
  }
  let equal = 0;
  for (const [a, b] of pairs) {
    assert.equal(same(a, b), asJson(a, b), `${JSON.stringify(a)} and ${JSON.stringify(b)}`);
    equal += same(a, b);
  }
  assert.ok(equal > 6000 && equal < pairs.length - 6000, `${equal} of ${pairs.length}`);
});
