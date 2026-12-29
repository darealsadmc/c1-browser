// A formula of the benchmark counts as right when it gives what the known answer gives. For that the registers have to
// take values that tell close formulas apart: `<` and `<=` differ only where both sides are equal.
//
// Here formulas are made at random, and one place of each is made wrong on purpose, always the same ones. Whether the
// two really differ is found out without the benchmark, by many random registers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, statesFor } from '../bench/benchmark/compare.js';
import { randomFrom } from '../bench/blind/random.js';

const STATES = [
  { 0: 3, 1: 4, 2: 9 },
  { 0: 200, 1: 7, 2: 1 },
  { 0: 0, 1: 9, 2: 77 },
];
const SEEDS = Array.from({ length: 20 }, (_, n) => n + 1);

const compiled = (text) => new Function('r0', 'r1', 'r2', `return ${text};`);
function verdictOf(truth, said, states, seed = 1) {
  const run = compiled(truth);
  const layer = {
    instructions: new Map([[5, { number: 1, name: 'one' }]]),
    step(at, r) {
      r[3] = run(r[0], r[1], r[2]);
      return { next: 9 };
    },
  };
  const rows = [{ explained: true, ways: [{ when: '', calls: [], does: `r3 = ${said};`, go: '-> 9', ran: true }] }];
  return judge(layer, 5, rows, statesFor(states, seed)).verdict;
}
const foundOut = (truth, said) => SEEDS.filter((seed) => verdictOf(truth, said, STATES, seed) === 'wrong').length;

test('the opposite comparison is found out with every seed', () => {
  assert.equal(foundOut('r0 < r1', 'r0 >= r1'), SEEDS.length);
});
test('<= in the place of < is found out with every seed', () => {
  assert.equal(foundOut('r0 < r1', 'r0 <= r1'), SEEDS.length);
});

const OPERATORS = ['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>', '>>>', '<', '<=', '>', '>=', '===', '!=='];
const CONSTANTS = [1, 2, 3, 7, 8, 13, 16, 31, 100, 255, 1000, 65535, 16777619];
const isPart = Array.isArray;
const textOf = (part) => (isPart(part) ? `(${part.map(textOf).join(' ')})` : String(part));

function madeAtRandom(random, deep = 2) {
  if (!deep || (deep === 1 && random.below(2))) return random.below(3) ? `r${random.below(3)}` : random.pick(CONSTANTS);
  return [madeAtRandom(random, deep - 1), random.pick(OPERATORS), madeAtRandom(random, deep - 1)];
}

// The same formula with one place changed: another operator, register or constant, the sides turned, or bits cut off.
function madeWrong(formula, random) {
  const places = [];
  const look = (part, path) => {
    places.push(path);
    if (isPart(part)) part.forEach((inner, n) => look(inner, [...path, n]));
  };
  look(formula, []);
  const change = (part) => {
    if (OPERATORS.includes(part)) return random.pick(OPERATORS.filter((other) => other !== part));
    if (typeof part === 'number') return part + random.pick([1, -1]);
    if (isPart(part)) return random.pick([[part[2], part[1], part[0]], [part, '|', 0], [part, '>>>', 0]]); // prettier-ignore
    return random.pick(['r0', 'r1', 'r2'].filter((other) => other !== part));
  };
  const at = (part, [next, ...rest]) =>
    next === undefined ? change(part) : part.map((inner, n) => (n === next ? at(inner, rest) : inner));
  return at(formula, random.pick(places));
}

function someNumber(random) {
  const near = random.below(9) - 4;
  const kinds = [near, random.below(300) - 100, 2 ** random.below(34) + near, random.below(2 ** 31), near + 0.5];
  return random.pick(kinds) * random.pick([1, 1, -1]);
}
// How many of so many random registers tell the two apart. Every third time two of them are equal.
function apart(one, other, random, times = 3000) {
  const [f, g] = [compiled(one), compiled(other)];
  let count = 0;
  for (let n = 0; n < times; n++) {
    const r = [0, 1, 2].map(() => someNumber(random));
    if (n % 3 === 0) r[random.below(3)] = r[random.below(3)];
    if (!Object.is(f(...r), g(...r))) count++;
  }
  return count;
}

const HOW_MANY = 400;
/** { caught, missed: [[formula, wrong one, share of random registers that tell them apart]] } */
function wrongOnPurpose(verdict, states, seed = 294) {
  const random = randomFrom(seed);
  const missed = [];
  let caught = 0;
  while (caught + missed.length < HOW_MANY) {
    const formula = madeAtRandom(random);
    if (!isPart(formula)) continue;
    const [truth, said] = [textOf(formula), textOf(madeWrong(formula, random))];
    const differ = apart(truth, said, random);
    if (!differ) continue;
    if (verdict(truth, said, states) === 'wrong') caught++;
    else missed.push([truth, said, differ / 3000]);
  }
  return { caught, missed };
}

test('formulas made wrong on purpose are found out, also with one recorded state', () => {
  for (const states of [STATES, STATES.slice(0, 1), [{ 0: 0, 1: 0, 2: 0 }]]) {
    const { missed } = wrongOnPurpose(verdictOf, states);
    const share = 1 - missed.length / HOW_MANY;
    assert.ok(share > 0.98, `${share} with ${states.length}: ${missed.slice(0, 5).join(' | ')}`);
  }
});

test('close formulas with lists, texts and answers are found out', () => {
  for (const [state, truth, said] of [
    [{ 0: 1, 1: [4, 5, 6] }, 'r1[r0]', 'r1[r0 & 1]'],
    [{ 0: 1, 1: [4, 5, 6] }, 'r0 < r1.length', 'r0 <= r1.length'],
    [{ 0: 1, 1: 'abc' }, 'r1[r0]', 'r1.charAt(r0)'],
    [{ 0: 1, 1: 'abc' }, 'r1.charCodeAt(r0)', 'r1.charCodeAt(r0) | 0'],
    [{ 0: 'ab', 1: 'cd' }, 'r0 < r1', 'r0 <= r1'],
    [{ 0: 'ab', 1: 'cd' }, 'r0 === r1', 'r0.length === r1.length'],
    [{ 0: true, 1: false }, 'r0 || r1', 'r0 !== r1'],
    [{ 0: 0 }, 'r0 * -1', '0 - r0'],
  ]) {
    assert.equal(verdictOf(truth, said, [state]), 'wrong', `${said} for ${truth}`);
  }
});

// The known gap: a register keeps the kind of value that it had, so what differs only for another kind stays unseen.
test('what differs only for another kind of value counts as right', () => {
  assert.equal(verdictOf('r0 === r1', 'r0 == r1', STATES), 'right');
});

test('a right formula stays right when it is written differently', () => {
  for (const [truth, said] of [
    ['r0 < r1', '!(r0 >= r1) && r1 > r0'],
    ['r0 ^ r1', '(r0 | r1) - (r0 & r1)'],
    ['(r0 * 2) | 0', 'r0 * 2 >> 0'],
  ]) {
    assert.equal(verdictOf(truth, said, STATES), 'right', said);
  }
});
