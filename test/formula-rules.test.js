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
