// The formulas of a VM from some of its instructions are those of the whole walk, for every way of every handler.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { explain, isExplained } from '../src/explain.js';
import { findDispatch, lift } from '../src/lift.js';
import { coverOf, liftByWays, rangesOf, withEveryWay } from '../src/lift-by-ways.js';
import { Ref } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const spell = (f) => JSON.stringify(f, (_, v) => (typeof v === 'symbol' ? String(v) : v instanceof Ref ? v.what : v));
// Way of a handler -> its formulas as a text, null if nothing explains it.
function formulasOf(lifted) {
  const found = new Map();
  for (const o of explain(lifted).opcodes.values()) {
    for (const [at, ways] of o.blocks) {
      for (const w of ways) {
        const effects = w.effects.map((e) => [e.target ?? e.place, e.f]);
        const all = [w.conditions, w.next, w.ends, w.calls.map((c) => c.f), effects, w.assumes, w.split];
        found.set(`${o.opcode} ${at} ${w.path}`, isExplained(w) ? spell(all) : null);
      }
    }
  }
  return found;
}
// Scopes and objects get their names in the order in which they are met. `names` holds which stands for which.
function isSame(a, b, names) {
  const NAME = /"(?:s\d+(?=\.)|o\d+(?="))/g;
  if (a === null || b === null) return a === b;
  if (a.replace(NAME, '') !== b.replace(NAME, '')) return false;
  const others = b.match(NAME) ?? [];
  return (a.match(NAME) ?? []).every((name, n) => {
    if (!names.has(name) && ![...names.values()].includes(others[n])) names.set(name, others[n]);
    return names.get(name) === others[n];
  });
}

const NAMES = [
  ...['plain/fnv1a', 'functions/stack', 'merged/sort', 'hard/3', 'random-8/1', 'virtualizer/fnv'],
  'guard-plain/gcd', // Constants that only the whole trace proves
  'boxed/fnv1a', // Opcodes that share a handler, and the last instruction
  'eval/fnv1a', // One run in all parts: what its functions are called
  'functions/direct', // Runs inside of a run
  'forms/switch', // What is known of a variable since the beginning
  'blind/checksum', // Functions that decode the program, and calls in a later part are no input
];
for (const name of NAMES) {
  test(`some instructions give the formulas of the whole walk: ${name}`, { skip }, async () => {
    const { script, seen } = caseNamed(name);
    const [records] = await traceOf(script(seen));
    const dispatch = findDispatch(records);
    const whole = lift(records, { dispatch });
    const { lifted, visits, read } = liftByWays(records, dispatch, { evenUnsure: true });
    // If the first instruction starts the run in which all others are, everything belongs to it.
    assert.ok(['boxed/fnv1a', 'functions/direct'].includes(name) ? read === visits : read < visits);
    assert.equal(visits, whole.cut);
    const [all, few] = [whole, lifted].map(formulasOf);
    assert.deepEqual([...few.keys()].sort(), [...all.keys()].sort());
    const names = new Map();
    for (const [way, f] of few) assert.ok(isSame(all.get(way), f, names), `${way}\n${all.get(way)}\n${f}`);
  });
}

test('a VM that takes nothing in is lifted by ways', { skip }, async () => {
  const { script, seen } = caseNamed('plain/fnv1a');
  const [records] = await traceOf(script(seen));
  assert.ok(liftByWays(records, findDispatch(records)));
});

// `k++` is `+k + 1` if an input can be in `k`. Here one is once, three instructions after it was read, and the way of
// `k++` is the same then. The other program writes its input into itself.
const VM = (program, more = '') => `(function (input, P) {
  var i = 0, k = 0, out = 0, r = [0, 0, 0];
  for (;;) {
    switch (P[i++]) {
      case 1: { var a = P[i++]; r[a] = P[i++]; break; }
      case 2: k++; break;
      case 3: out = out ^ k; break;
      case 4: { var b = P[i++]; r[b] = input[P[i++]]; break; }
      case 5: { var c = P[i++]; r[c] = r[P[i++]]; break; }
      case 6: k = r[P[i++]]; break;
      ${more}
      case 9: return out;
    }
  }
})([7, 8], [${program}]);`;
const ROUNDS = Array.from({ length: 12 }, (_, n) => [1, 1, n + 3, 5, 2, 1, 6, 2, 2, 3]).flat();
const WRITES = 'case 7: { var d = P[i++]; P[d] = r[P[i++]]; break; }';
for (const [what, script] of [
  ['an input reaches a counter', VM([...ROUNDS, 4, 1, 0, 5, 2, 1, 6, 2, 2, 3, ...ROUNDS, 9])],
  ['an input is written into the program', VM([...ROUNDS, 4, 1, 0, 7, 0, 1, ...ROUNDS, 9], WRITES)],
]) {
  test(`a VM is not lifted by ways if ${what}`, { skip }, async () => {
    const [records] = await traceOf(script);
    const dispatch = findDispatch(records);
    assert.equal(lift(records, { dispatch }).cut > 100, true);
    assert.equal(liftByWays(records, dispatch), null);
  });
}

test('few instructions have every way in them so often as they can, the short ones first', () => {
  const made = [new Set('ab'), new Set('a'), new Set('b'), new Set('bc')];
  assert.deepEqual(coverOf(made, [10, 1, 1, 5], 1), [1, 2, 3]);
  assert.deepEqual(coverOf(made, [1, 1, 1, 1], 9), [0, 1, 2, 3]);
});
test('instructions that lie close together are read as one part', () => {
  const alone = { before: [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8], last: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] };
  assert.deepEqual(rangesOf([0, 2, 9], alone), [
    [0, 2],
    [8, 9],
  ]);
});
test('with an instruction the run is read that it started, and before it what came before in its own run', () => {
  // 3 starts the run of 4 to 6, and 7 goes on behind 3.
  const nested = { before: [-1, 0, 1, 2, 3, 4, 5, 3, 7], last: [0, 1, 2, 6, 4, 5, 6, 7, 8] };
  assert.deepEqual(rangesOf([0, 3], nested), [
    [0, 0],
    [2, 6],
  ]);
  assert.deepEqual(rangesOf([0, 7], nested), [
    [0, 0],
    [3, 7],
  ]);
});
test('of a way that no chosen instruction went, the cheapest one is read', () => {
  assert.deepEqual(withEveryWay([1], [0, 0, 1, 2, 1], [9, 1, 5, 3, 4]), [1, 3, 4]);
});
