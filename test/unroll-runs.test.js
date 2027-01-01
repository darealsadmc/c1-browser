// Instructions whose loops were taken apart do the same as before, see core/src/loops. C1_COUNT=<n>
// makes so many random ones, C1_SEED=<n> others.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { num } from '../src/formula.js';
import { answersOf, skip } from './built-core.js';
import { readMade } from './read-made.js';
import { sameAsStored } from './stored.js';
import { lineOf } from './told-loops.js';
import { compared, instructionOf } from './unroll-programs.js';

const COUNT = Number(process.env.C1_COUNT ?? 4000);
const SEED = Number(process.env.C1_SEED ?? 1);
const STORED = 1000;
/** What the core makes of these instructions */
const madeOf = (all) => {
  const answers = answersOf('loops', all.map((given) => JSON.parse(lineOf(given, given.says)))); // prettier-ignore
  return all.map((given, n) => readMade(answers[n], given));
};
const comparedOnCore = (given) => compared(given, madeOf([given])[0]);

const v = (name) => ['var', name];
const [PAGE, STACK] = [
  ['object', 'page'],
  ['object', 'stack'],
];
const LENGTH = num('length');
const lengthOf = (list) => ['cell', list, LENGTH];
const plus = (f, n) => ['+', f, num(n)];
const put = (target, f, since = 0) => ({ place: JSON.stringify(target), target, f, since });
const set = (place, f, since = 0) => ({ place, target: null, f, since });
const LOG = { f: ['invoke', ['global', 'log'], num(undefined), num(1)] };

/** `first; for (i = 0; i < 3; i++) each; last`, in states with these lists and variables. The first one is recorded. */
function loopOf({ first = [], each = [], calls = [], last = [], rounds = num(3) }, ...states) {
  const way = (conditions, effects, rest) => ({
    conditions,
    effects,
    calls: [],
    next: undefined,
    proven: true,
    ...rest,
  });
  const isInside = ['<', v('i'), rounds];
  const goes = { ends: 'loop', here: ['here', 0] };
  const loop = [
    way([[isInside, true]], [...each, set('i', plus(v('i'), 1), calls.length)], { ...goes, calls }),
    way([[isInside, false]], last, { next: ['pc', 1] }),
  ];
  const all = states.map(({ a, b = a, page = [1], stack = [1], r0 = 0 }) => ({
    vars: new Map(Object.entries({ a, b, r0, r1: 0, i: 0 })),
    objects: new Map(Object.entries({ page, stack })),
  }));
  const heldBy = (f) => (f[0] === 'object' ? all[0].objects : all[0].vars).get(f[1]);
  const areLists = (...of) => of.every((f) => Array.isArray(heldBy(f)));
  const tables = {
    isApart: (f, g) => areLists(f, g) && heldBy(f) !== heldBy(g),
    isArray: (f) => areLists(f),
  };
  const ways = [way([], [...first, set('i', num(0))], { ends: 'loop', here: ['pc', 1] })];
  const n = { pc: 0, opcode: 0, bytes: new Map([[0, 0]]), operands: new Map(), ways, paths: new Map() };
  const lasting = new Set(['a', 'b', 'r0', 'r1']);
  const lists = [v('a'), v('b'), PAGE, STACK];
  const says = {
    bytes: n.bytes,
    apart: lists.flatMap((f) => lists.filter((g) => tables.isApart(f, g)).map((g) => [f, g])),
    arrays: lists.filter((f) => tables.isArray(f)),
    kept: [STACK],
  };
  return { n, says, blocks: new Map([['loop', loop]]), lasting, program: [0], states: all };
}
function isSame(given) {
  const { is, why, compares } = comparedOnCore(given);
  assert.equal(is, 'same', why);
  assert.equal(compares, given.states.length);
}

test('the length of a list behind a loop that writes into it (#548)', { skip }, () => {
  const states = [{ a: [5, 6, 7] }, { a: [5] }, { a: [] }];
  isSame(loopOf({ each: [put([v('a'), num(1)], num(4))], last: [set('r1', lengthOf(v('a')))] }, ...states));
  const pops = put([v('a'), LENGTH], plus(lengthOf(v('a')), -1));
  isSame(loopOf({ each: [put([v('a'), num(1)], num(4))], last: [pops] }, ...states));
  isSame(loopOf({ first: [pops], each: [put([v('a'), num(4)], num(4))] }, ...states.slice(0, 2)));
});
test('a length that is asked for in each round names each end once', { skip }, () => {
  const each = [put([v('a'), num(1)], num(4)), set('r1', lengthOf(v('a')))];
  const { made } = comparedOnCore(loopOf({ each }, { a: [5, 6] }, { a: [] }));
  const { f } = made.ways[0].effects.find((e) => e.place === 'r1');
  assert.deepEqual(f, ['call', 'max', num(undefined), lengthOf(v('a')), num(2)]);
});
test('an entry behind the end of a list that was made shorter is gone', { skip }, () => {
  const first = [put([v('a'), LENGTH], plus(lengthOf(v('a')), -1))];
  const reads = set('r1', ['cell', v('a'), num(2)]);
  const { made } = comparedOnCore(loopOf({ first, last: [reads] }, { a: [1, 2, 3, 4] }));
  assert.deepEqual(made.ways[0].conditions, [[['<', num(2), plus(lengthOf(v('a')), -1)], true]]);
  assert.equal(comparedOnCore(loopOf({ first, last: [reads] }, { a: [1, 2, 3, 4] }, { a: [1, 2, 3] })).is, 'same');
});
test('one list with two names', { skip }, () => {
  const list = [1, 2];
  const given = loopOf(
    { each: [put([v('a'), num(3)], num(4))], last: [set('r1', lengthOf(v('b')))] },
    { a: list, b: list },
  );
  assert.equal(comparedOnCore(given).is, 'stays');
});
test('what a call in a loop can have seen of a list stays (#549)', { skip }, () => {
  const each = [put([PAGE, num(0)], v('i'))];
  const states = [{ a: [], page: [7, 8] }];
  isSame(loopOf({ each, calls: [LOG] }, ...states));
  const count = (list) => {
    const { made } = comparedOnCore(loopOf({ each: [put([list, num(0)], v('i'))], calls: [LOG] }, ...states));
    return made.ways[0].effects.filter((e) => e.target).length;
  };
  assert.equal(count(PAGE), 3);
  assert.equal(count(STACK), 1); // Only the interpreter has it
});
test('a list that a call was given is seen by it, whoever has it', { skip }, () => {
  const pops = put([STACK, LENGTH], plus(lengthOf(STACK), -1), 1);
  const calls = [{ f: [...LOG.f.slice(0, 3), STACK] }];
  isSame(loopOf({ each: [pops], calls }, { a: [], stack: [1, 2, 3, 4] }));
});
test('a variable that held undefined is not known behind a loop that writes it (#554)', { skip }, () => {
  const each = [set('r1', ['cell', v('a'), num(1)])];
  const given = loopOf({ first: [set('r1', num(undefined))], each, rounds: v('r0') }, { a: [5, 6], r0: 2 });
  const { made } = comparedOnCore(given);
  assert.equal(made.known.get('loop').has(JSON.stringify(v('r1'))), false);
});
test('a loop stays where a formula cannot say what it does to a list', { skip }, () => {
  const name = put([v('a'), ['<', v('r0'), num(1)]], num(4)); // `a[r0 < 1]` is a name and no entry
  const length = set('r1', lengthOf(v('a')));
  assert.equal(madeOf([loopOf({ each: [name], last: [length] }, { a: [5] })])[0], null);
  // A round makes a list, fills it and asks for its length: nothing says what came first.
  const made = ['result', 0];
  const each = [put([made, num(2)], num(5), 1), set('r1', lengthOf(made), 1)];
  assert.equal(madeOf([loopOf({ each, calls: [{ f: ['fresh', 'array'] }] }, { a: [] })])[0], null);
});
function* instructions(seed) {
  for (; ; seed++) {
    try {
      const given = instructionOf(seed);
      if (given.n.paths.size) yield { seed, given };
    } catch (e) {
      if (e.constructor.name !== 'Unclear') throw e;
    }
  }
}
test('random instructions do the same without their loops', { skip }, () => {
  const all = instructions(SEED * 100_000)
    .take(COUNT)
    .toArray();
  const made = madeOf(all.map(({ given }) => given));
  const counts = { same: 0, stays: 0, unclear: 0 };
  for (const [n, { seed, given }] of all.entries()) {
    const { is, why } = compared(given, made[n]);
    assert.notEqual(is, 'other', `instruction ${seed}: ${why}`);
    counts[is]++;
  }
  assert.ok(counts.same > COUNT / 2, JSON.stringify(counts));
});

// What no random instruction has, at a few of them: nobody can run these.
const BENDS = [
  // A round asks what a call in it gave, as `next()` does.
  ({ blocks }) => {
    for (const w of blocks.get('loop')) if (w.calls.length) w.conditions.push([['<', ['result', 0], ['num', 5]], true]);
  },
  // It doubles with every round.
  ({ blocks }) => blocks.get('loop')[0].effects.push({ place: 'big', target: null, f: ['+', BIG, BIG], since: 0 }),
  ({ blocks }) => blocks.get('loop').forEach((w) => delete w.here),
  ({ blocks }) => (blocks.get('loop').at(-1).proven = false),
  ({ n }) => (n.ways[0].proven = false),
  ({ blocks }) => blocks.get('loop')[0].conditions.push([['threw', 0], true]),
  // A read in a round failed, or is a step of its own.
  ({ blocks }) => blocks.get('loop').forEach((w) => w.calls.push({ f: ['cell', num(null), num('x')], isTried: true })),
  ({ blocks }) => blocks.get('loop').forEach((w) => w.calls.push({ f: ['cell', ['object', 'stack'], num(0)] })),
  // A call in a round moves what lies in a list.
  ({ blocks }) => blocks.get('loop').forEach((w) => w.calls.slice(-1).forEach((c) => (c.moves = true))),
  // The address where it goes on lies in memory, and the code behind it is asked for as well.
  ({ blocks }) => {
    const [w] = blocks.get('loop').slice(-1);
    [w.here, w.next] = [['cell', ['var', 'kept'], ['num', 2]], null];
    for (const o of blocks.get('search') ?? []) o.effects.push({ place: 'at', target: null, f: ['here', 3], since: 0 });
  },
];
const BIG = ['var', 'big'];
const bent = (given, seed) => {
  if (seed % 5 === 0) BENDS[(seed / 5) % BENDS.length](given);
  return given;
};
test('loops are taken apart as far as they were', { skip: skip || !!process.env.C1_SEED }, () => {
  const all = instructions(100_000).take(STORED).toArray();
  const lines = all.map(({ seed, given }) => JSON.parse(lineOf(bent(given, seed), given.says)));
  const answers = answersOf('loops', lines);
  const kinds = Map.groupBy(answers, (one) => (!one ? 'stays' : one.known ? 'partly' : one.recorded ? 'recorded' : 'decided')); // prettier-ignore
  assert.equal(kinds.size, 4, [...kinds.keys()].join());
  sameAsStored('loops', lines, answers);
});
