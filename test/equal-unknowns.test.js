// Parts that `prove` cannot calculate: two readings of one place are one value, two calls are not.
import assert from 'node:assert/strict';
import test from 'node:test';
import { equal } from '../src/equal.js';
import { calculate, formulaOf } from '../src/expression.js';
import { text } from '../src/formula.js';
import { simplify } from '../src/simplify-bits.js';
import { hasSolver } from '../src/solver.js';

const verdict = async (a, b) => (await equal(formulaOf(a), formulaOf(b))).verdict;

for (const [a, b] of [
  ['x === y ? r[x] : 0', 'x === y ? r[y] : 0'],
  ['x === 1 ? r[x] : 0', 'x === 1 ? r[1] : 0'],
  ['r[x + 1]', 'r[1 + x]'],
  ["r['1']", 'r[1]'],
  ['s.charCodeAt(x)', 's.charCodeAt(x + 0)'],
])
  test(`no impossible input refutes ${a} and ${b}`, async () => {
    assert.notEqual(await verdict(a, b), 'refuted');
  });

test('two calls of Math.random are not proven to give the same', async () => {
  assert.notEqual(await verdict('Math.random()', 'Math.random()'), 'proven');
});

// Real objects with the values of an input, made without the code under test. A place with two values is an error.
function objectsFrom(inputs) {
  const values = { x: 0, y: 0, ...Object.fromEntries([...inputs].filter(([name]) => /^\w+$/.test(name))) };
  const readings = [...inputs].map(([name, value]) => ({ name, value, f: formulaOf(name) })).filter((r) => r.f[0] !== 'var'); // prettier-ignore
  const made = () => {
    const letters = new Map();
    const world = { ...values, r: {}, q: {}, s: { charCodeAt: (n = 0) => letters.get(Math.trunc(n) || 0) } };
    const real = (source) => new Function(...Object.keys(world), `return ${source}`)(...Object.values(world));
    return { letters, world, real };
  };
  // Where a reading is can depend on the value of another one, so this goes on until no place changes.
  let last = made();
  let before;
  for (let round = 0; round < 20; round++) {
    const next = made();
    const places = readings.map(({ name, value, f }) => {
      const isLetter = f[0] === 'call';
      const key = isLetter ? Math.trunc(f[3] ? last.real(text(f[3])) : 0) || 0 : String(last.real(text(f[2])));
      const owner = isLetter ? 's' : last.real(text(f[1])) === last.world.r ? 'r' : 'q';
      const old = isLetter ? next.letters.get(key) : next.world[owner][key];
      if (isLetter) next.letters.set(key, value);
      else next.world[owner][key] = value;
      return {
        place: `${owner} ${key}`,
        clash: old !== undefined && old !== value && `${name} is ${value} and ${old}`,
      };
    });
    const now = places.map((p) => p.place).join();
    if (now === before) {
      for (const { clash } of places) assert.ok(!clash, clash);
      return next.real;
    }
    [last, before] = [next, now];
  }
  throw new Error('The places never stay the same');
}
function randomFrom(seed) {
  return (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
}
function randomFormula(any, depth = 2) {
  const key = () => ['x', 'y', '0', '1', "'1'", 'x + 1', '1 + y', 'r[x]', 'r[1]'][any(9)];
  const reads = [
    (k) => `r[${k}]`,
    (k) => `q[${k}]`,
    (k) => `s.charCodeAt(${k})`,
    (k) => `(x > y ? r : q)[${k}]`,
    (k) => `(y ? r : r)[${k}]`,
  ];
  const read = () => reads[any(5)](key());
  if (!depth) return any(2) ? read() : ['x', 'y', '1'][any(3)];
  const inner = () => randomFormula(any, depth - 1);
  if (!any(3)) return `(x === ${any(2) ? 'y' : '1'} ? ${inner()} : ${inner()})`;
  return `(${inner()} ${['+', '-', '^', '&', '==='][any(5)]} ${inner()})`;
}
// Two formulas with other words: one names a place in another way, or another place. Some are equal and some are not.
const CHANGES = [['r[x]', 'r[y]'], ['r[y]', 'r[x]'], ['x + 1', '1 + x'], ["'1'", '1'], ['r[1]', 'r[x]'], ['+', '-']]; // prettier-ignore
function randomPair(any) {
  for (;;) {
    const a = randomFormula(any);
    const [from, to] = CHANGES[any(CHANGES.length)];
    if (a.includes(from)) return [a, a.replace(from, to)];
  }
}

test('every input that refutes can exist, and plain JavaScript differs for it', async () => {
  const any = randomFrom(7);
  const seen = {};
  for (let n = 0; n < 400; n++) {
    const [a, b] = randomPair(any);
    const { verdict: said, counter, why } = await equal(formulaOf(a), formulaOf(b), { tries: 300 });
    seen[said] = (seen[said] ?? 0) + 1;
    if (said === 'open') assert.ok(why, a);
    if (said !== 'refuted') continue;
    const real = objectsFrom(counter.inputs);
    assert.deepEqual([real(a), real(b)], [counter.a.value, counter.b.value], `${a} and ${b}`);
    assert.notStrictEqual(real(a), real(b));
  }
  assert.ok(seen.refuted > 50 && seen.tested > 20, JSON.stringify(seen));
});

const noSolver = hasSolver() ? false : 'z3-solver is not installed (C1_Z3 names its folder)';
test('what is proven holds for real objects', { skip: noSolver }, async () => {
  for (const [a, b] of [
    ['x === y ? r[x] : 0', 'x === y ? r[y] : 0'],
    ['x === 1 ? r[x] : 0', 'x === 1 ? r[1] : 0'],
    ['r[x + 1]', 'r[1 + x]'],
    ["r['1']", 'r[1]'],
    ['s.charCodeAt(x) ^ y', 'y ^ s.charCodeAt(x + 0)'],
    ['x === y ? r[r[x]] : 0', 'x === y ? r[r[y]] : 0'],
  ]) {
    const { verdict: said, why } = await equal(formulaOf(a), formulaOf(b), { solver: true });
    assert.equal(said, 'proven', `${a}: ${why}`);
  }
  const any = randomFrom(11);
  let proven = 0;
  for (let n = 0; n < 60; n++) {
    const [a, b] = randomPair(any);
    const { verdict: said, counter } = await equal(formulaOf(a), formulaOf(b), { solver: true, tries: 20, seconds: 5 });
    if (said === 'refuted') objectsFrom(counter.inputs);
    if (said !== 'proven') continue;
    proven++;
    for (let k = 0; k < 40; k++) {
      const row = () => Object.fromEntries([-1, 0, 1, 2, 3, 4].map((at) => [at, any(5) - 1]));
      const [r, q, codes] = [row(), row(), row()];
      const s = { charCodeAt: (at = 0) => codes[at] };
      const go = (f) => new Function('x', 'y', 'r', 'q', 's', `return ${f}`);
      const given = [any(4), any(4), r, q, s];
      assert.deepEqual(go(a)(...given), go(b)(...given), `${a} and ${b}`);
    }
  }
  assert.ok(proven > 5, `${proven}`);
});

test('a call is not taken for one value, and what cannot be judged is open', async () => {
  const about = async (a, b, more) => equal(formulaOf(a), formulaOf(b), more);
  for (const source of ['Math.random()', 'Date.now()', 'f(x)', 'r[f(x)]']) {
    const found = await about(source, source);
    assert.equal(found.verdict, 'tested');
    assert.match(found.why, /something else at each call/);
    // Nothing is taken away around it.
    const { formula } = await simplify(formulaOf(`${source} - ${source}`));
    assert.equal(text(formula), text(formulaOf(`${source} - ${source}`)));
  }
  // Math.random() is never 5, and the time is not below 0.
  assert.equal(await verdict('Math.random() < 1', 'true'), 'tested');
  assert.equal(await verdict('Date.now() >= 0', 'true'), 'tested');
  assert.equal(await verdict('f(x) + 1', 'f(x)'), 'refuted');
  // A letter that was read is inside of its text.
  assert.equal(await verdict('s.charCodeAt(3) >= 0 && s.length > 3', 'true'), 'tested');
  assert.equal(await verdict('s.charCodeAt(0) + s.length', 's.length'), 'refuted');
  const open = await about('s.slice(0) === s.slice()', 'true');
  assert.deepEqual([open.verdict, /several ways/.test(open.why)], ['open', true]);
  const unsettled = await about('(r || q)[x]', '(r || q)[x + 0]');
  assert.deepEqual([unsettled.verdict, /which object/.test(unsettled.why)], ['open', true]);
  // Parts of a known text are calculated.
  assert.equal(calculate(formulaOf("'abc'[1] + 'abc'.length"), new Map()), 'b3');
  assert.equal(await verdict("'abc'[1]", "'b'"), 'proven');
});
