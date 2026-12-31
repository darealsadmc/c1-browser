// Instructions whose loops were taken apart do the same as before, see src/unroll.js.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { num } from '../src/formula.js';
import { unroll } from '../src/unroll.js';
import { compared, instructionOf } from './unroll-programs.js';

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
    isKept: (f) => f === STACK || f[1] === 'stack',
  };
  const ways = [way([], [...first, set('i', num(0))], { ends: 'loop', here: ['pc', 1] })];
  const n = { pc: 0, opcode: 0, bytes: new Map([[0, 0]]), operands: new Map(), ways, paths: new Map() };
  const lasting = new Set(['a', 'b', 'r0', 'r1']);
  return { n, blocks: new Map([['loop', loop]]), lasting, tables, program: [0], states: all };
}
function isSame(given) {
  const { is, why, compares } = compared(given);
  assert.equal(is, 'same', why);
  assert.equal(compares, given.states.length);
}

test('the length of a list behind a loop that writes into it (#548)', () => {
  const states = [{ a: [5, 6, 7] }, { a: [5] }, { a: [] }];
  isSame(loopOf({ each: [put([v('a'), num(1)], num(4))], last: [set('r1', lengthOf(v('a')))] }, ...states));
  const pops = put([v('a'), LENGTH], plus(lengthOf(v('a')), -1));
  isSame(loopOf({ each: [put([v('a'), num(1)], num(4))], last: [pops] }, ...states));
  isSame(loopOf({ first: [pops], each: [put([v('a'), num(4)], num(4))] }, ...states.slice(0, 2)));
});
test('a length that is asked for in each round names each end once', () => {
  const each = [put([v('a'), num(1)], num(4)), set('r1', lengthOf(v('a')))];
  const { made } = compared(loopOf({ each }, { a: [5, 6] }, { a: [] }));
  const { f } = made.ways[0].effects.find((e) => e.place === 'r1');
  assert.deepEqual(f, ['call', 'max', num(undefined), lengthOf(v('a')), num(2)]);
});
test('an entry behind the end of a list that was made shorter is gone', () => {
  const first = [put([v('a'), LENGTH], plus(lengthOf(v('a')), -1))];
  const reads = set('r1', ['cell', v('a'), num(2)]);
  const { made } = compared(loopOf({ first, last: [reads] }, { a: [1, 2, 3, 4] }));
  assert.deepEqual(made.ways[0].conditions, [[['<', num(2), plus(lengthOf(v('a')), -1)], true]]);
  assert.equal(compared(loopOf({ first, last: [reads] }, { a: [1, 2, 3, 4] }, { a: [1, 2, 3] })).is, 'same');
});
test('one list with two names', () => {
  const list = [1, 2];
  const given = loopOf(
    { each: [put([v('a'), num(3)], num(4))], last: [set('r1', lengthOf(v('b')))] },
    { a: list, b: list },
  );
  assert.equal(compared(given).is, 'stays');
});
test('what a call in a loop can have seen of a list stays (#549)', () => {
  const each = [put([PAGE, num(0)], v('i'))];
  const states = [{ a: [], page: [7, 8] }];
  isSame(loopOf({ each, calls: [LOG] }, ...states));
  const count = (list) => {
    const { made } = compared(loopOf({ each: [put([list, num(0)], v('i'))], calls: [LOG] }, ...states));
    return made.ways[0].effects.filter((e) => e.target).length;
  };
  assert.equal(count(PAGE), 3);
  assert.equal(count(STACK), 1); // Only the interpreter has it
});
test('a list that a call was given is seen by it, whoever has it', () => {
  const pops = put([STACK, LENGTH], plus(lengthOf(STACK), -1), 1);
  const calls = [{ f: [...LOG.f.slice(0, 3), STACK] }];
  isSame(loopOf({ each: [pops], calls }, { a: [], stack: [1, 2, 3, 4] }));
});
test('a variable that held undefined is not known behind a loop that writes it (#554)', () => {
  const each = [set('r1', ['cell', v('a'), num(1)])];
  const given = loopOf({ first: [set('r1', num(undefined))], each, rounds: v('r0') }, { a: [5, 6], r0: 2 });
  const { made } = compared(given);
  assert.equal(made.known.get('loop').has(JSON.stringify(v('r1'))), false);
});
test('a loop stays where a formula cannot say what it does to a list', () => {
  const madeOf = ({ n, blocks, lasting, tables }) => unroll(n, blocks, lasting, tables);
  const name = put([v('a'), ['<', v('r0'), num(1)]], num(4)); // `a[r0 < 1]` is a name and no entry
  const length = set('r1', lengthOf(v('a')));
  assert.equal(madeOf(loopOf({ each: [name], last: [length] }, { a: [5] })), null);
  // A round makes a list, fills it and asks for its length: nothing says what came first.
  const made = ['result', 0];
  const each = [put([made, num(2)], num(5), 1), set('r1', lengthOf(made), 1)];
  assert.equal(madeOf(loopOf({ each, calls: [{ f: ['fresh', 'array'] }] }, { a: [] })), null);
});
test('random instructions do the same without their loops', () => {
  const counts = { same: 0, stays: 0, unclear: 0 };
  for (let seed = 1; seed <= 1200; seed++) {
    let given;
    try {
      given = instructionOf(seed);
    } catch (e) {
      if (e.constructor.name !== 'Unclear') throw e;
      continue;
    }
    const { is, why } = compared(given);
    assert.notEqual(is, 'other', `instruction ${seed}: ${why}`);
    counts[is]++;
  }
  assert.ok(counts.same > 700, JSON.stringify(counts));
});
