// Where the functions of random VMs find their values when they begin, in Rust, compared with src/guests.js: what is an
// argument, what the function makes for itself, and what lay around it. random-lifts.js says what can be set.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explain } from '../src/explain.js';
import { UNKNOWN, walk } from '../src/formula.js';
import { Beginning, Guests, wayTo } from '../src/guests.js';
import { instructionsOf } from '../src/instructions.js';
import { OTHER, Ref } from '../src/shadow.js';
import { skip as noCore } from './core.js';
import { skip } from './hook.js';
import { compareLifts, randomFrom, stackVm } from './random-lifts.js';
import { fresh, liftOf, valueOf } from './told-lifts.js';
import { told } from './told-programs.js';

const str = JSON.stringify;
const orUnknown = (v) => (v === UNKNOWN ? '?' : valueOf(v));
const once = (list) => [...new Map(list.map((f) => [str(f), f])).values()];
const SEEN = {};
const add = (name, n = 1) => (SEEN[name] = (SEEN[name] ?? 0) + n);

const KEYS = ['0', '1', '2', 'length', 'pop', 'up', 'a b', '5x'];
// Objects that no small VM has: lists and memories that one call makes and another one finds, and functions.
const MADE = [
  new Ref(91001, 'Array'),
  new Ref(91002, 'object'),
  new Ref(91003, 'Array'),
  new Ref(91004, 'object'),
  new Ref(91005, 'native', 'pop'),
  new Ref(91006, 'function', '4:120'),
  Object.assign(new Ref(91007, 'text', 'ab'), { length: 9 }),
];
const PLAIN = [0, 1, 2, 5, -0, NaN, 'a', 'a"b', '', null, undefined, true, OTHER];

/** The same lift with other calls: what each gave, what the caller put into memory before, and what lay there */
function caseOf(lifted, below) {
  const pick = (list) => list[below(list.length)];
  const there = lifted.steps.flatMap((step) => step.stretches.flatMap((s) => [...s.reads.values()]));
  const refs = [...new Map([...there.filter((v) => v instanceof Ref), ...MADE].map((v) => [v.id, v])).values()];
  const some = () => pick([...PLAIN, ...refs, ...MADE, ...MADE]);
  const inRuns = lifted.runs.map((run) => {
    if (!run.parent) return run;
    // As a caller does it: the same object in a place that the function reads, and in what it was given.
    const setUp = new Map();
    const holders = [pick(refs), pick(MADE), pick(MADE)];
    for (const holder of holders)
      for (let left = below(4); left; left--)
        setUp.set(`${holder.id}.${pick(KEYS)}`, { v: some(), isSaid: below(2) === 0 });
    const values = below(3) ? [some(), ...Array.from({ length: below(4) }, some)] : (run.values ?? [undefined]);
    const newest = pick([run.newest, 91000, 91002, 91008, 0]);
    const home = below(3) ? run.home : pick([...setUp.keys(), undefined]);
    return { ...run, setUp: new Map([...(run.setUp ?? []), ...setUp]), values, newest, home };
  });
  const begun = new Set();
  const steps = lifted.steps.map((step) => {
    const isFirst = !begun.has(step.run);
    begun.add(step.run);
    const run = inRuns[step.run];
    const [first, ...rest] = step.stretches;
    const reads = new Map(first.reads);
    const effects = [...first.effects];
    const place = () => `${pick(MADE).id}.${pick(KEYS)}`;
    if (isFirst && run.parent) {
      // What a function finds is most often what its call put there or gave.
      for (const [at, { v }] of run.setUp) if (below(3)) reads.set(at, below(9) ? v : some());
      for (let left = below(5); left; left--) reads.set(place(), pick([...run.values, some()]));
      for (const name of ['f1.x', 'f1.y', 'f1.z'])
        if (below(3)) reads.set(name, pick([...run.values, some(), ...MADE]));
    } else if (isFirst) for (let left = below(6); left; left--) reads.set(place(), pick(MADE));
    if (!below(30)) effects.push({ place: place(), target: null, f: ['num', 1], v: some(), since: 0 });
    return { ...step, stretches: [{ ...first, reads, effects }, ...rest] };
  });
  const now = new Map(lifted.steps.map((step, n) => [step, steps[n]]));
  const runs = inRuns.map((r) => (r.parent ? { ...r, parent: { ...r.parent, step: now.get(r.parent.step) } } : r));
  const began = new Map(lifted.began);
  for (const at of ['f1.x', 'f1.y', '91001.0', '91002.up'])
    if (!below(4)) began.set(at, pick(['own', 'worked out', null]));
  return { ...lifted, steps, runs, began };
}

const CASES = new Map(); // Both sides ask for the case of a lift.
let count = 0;
function caseFor(given) {
  if (!CASES.has(given)) {
    CASES.clear();
    const lifted = caseOf(given, randomFrom(++count));
    CASES.set(given, { lifted, asked: askedOf(lifted) });
  }
  return CASES.get(given);
}
// The places of each function, and which of them are lists with a name
function askedOf(lifted) {
  const formulas = new Map();
  for (const step of lifted.steps) {
    if (!formulas.has(step.run)) formulas.set(step.run, []);
    for (const s of step.stretches)
      formulas
        .get(step.run)
        .push(
          ...s.effects.flatMap((e) => [e.f, ...(e.target ? [['cell', ...e.target]] : [])]),
          ...s.conditions.map(([f]) => f),
          ...[...s.reads.keys()].filter((at) => at && !/^(\d|global)/.test(at)).map((name) => ['var', name]),
        );
  }
  const places = [...formulas].map(([run, all]) => {
    const those = once(all.flatMap((f) => [...walk(f)]).filter(([op]) => /^(var|cell|object)$/.test(op)));
    const entries = ['f1.x', 'f1.y', 'f1.z'].flatMap((name) =>
      [0, 1, 'up'].map((key) => ['cell', ['var', name], ['num', key]]),
    );
    return [run, [...those.slice(0, 40), ...['f1.x', 'f1.y', 'f1.z'].map((name) => ['var', name]), ...entries]];
  });
  return Object.fromEntries(places);
}
const lineOf = (given) => {
  const { lifted, asked } = caseFor(given);
  return liftOf(fresh(lifted), {
    asked: Object.entries(asked).map(([run, all]) => [Number(run), once(all).map(told)]),
  });
};
// A function around it has a name for every third object.
const around = (known) => {
  const [{ v }] = known;
  add('asked outside');
  return v.id % 3 === 0 && known.every((one) => one.v === v) ? `out${v.id}` : null;
};
function foundIn(given) {
  const { lifted, asked } = caseFor(given);
  const guests = new Guests(lifted, 0);
  const explained = explain(lifted);
  const out = [];
  for (const guest of new Set(lifted.runs.filter((r) => r.parent).map((r) => guests.of(r)))) {
    const { starts } = instructionsOf(lifted, explained, guest.runs, guests);
    const places = once(asked[guest.runs[0].index] ?? []);
    const lists = places.filter((_, n) => n % 5 === 1).map((f, n) => ({ name: `list${n}`, f }));
    const beginning = new Beginning(starts, guests, around, lists);
    const found = places.map((f, n) => {
      const at = f[0] === 'cell' && f[2][0] === 'num' && typeof f[2][1] === 'number' ? f[2][1] : undefined;
      const name = n % 5 === 1 ? `list${(n - 1) / 5}` : `v${n}`;
      const text = beginning.found(beginning.valuesOf(f), name, { at, cells: beginning.cellsOf(f) });
      add(kindOf(text, name));
      return [text, [...beginning.uses]];
    });
    const { taken, guessed } = beginning;
    add('guessed', guessed.size);
    const names = places.filter(([op]) => op === 'var').map(([, name]) => name);
    const own = guest.runs.map((run) => names.map((name) => guests.isOfInterpreter(run, name)));
    add('of the interpreter', own.flat().filter(Boolean).length);
    out.push([found, [...taken].sort(([a], [b]) => a - b), [...guessed], own, waysIn(lifted, guests, starts, guest)]);
  }
  return out;
}
function kindOf(text, name) {
  if (text === null || text === 'this' || text === '[...arguments]' || text === 'undefined') return `${text}`;
  if (text.endsWith('/* assumed */')) return 'assumed';
  if (/^[[{]/.test(text)) return text.length > 2 ? 'a new list' : 'an empty one';
  if (/^out/.test(text)) return /[.[]/.test(text) ? 'an entry outside' : 'outside';
  if (/^this/.test(text)) return 'a way from this';
  return text === name ? 'an argument' : /^[a-z]/.test(text) ? 'another name' : 'a constant';
}
// What lay around each run, and the ways from two objects there to all others
function waysIn(lifted, guests, starts, guest) {
  const outer = lifted.runs[guest.runs[0].parent.run];
  const [from] = instructionsOf(lifted, explain(fresh(lifted)), [outer], guests).starts;
  return guest.runs.map((run) => {
    const { cells, often } = guests.memoryAt(run, from);
    const entries = [...cells].filter(([at]) => /^\d/.test(at));
    const objects = entries.map(([, v]) => v).filter((v) => v instanceof Ref);
    const ids = [...new Set(objects.map((v) => v.id))].sort((a, b) => a - b);
    const roots = [['a', ids[0]], ['b', ids.at(-1)], ['c', 91002]].filter(([, id]) => id !== undefined); // prettier-ignore
    const ways = ids.map((id) => {
      const way = wayTo(id, roots, cells);
      add(way ? 'one way' : 'no way');
      return way && [way.text, often.has(way.last)];
    });
    return [ids, ways, entries.map(([at, v]) => `${at} ${str(orUnknown(v))}`).sort()];
  });
}

const CALLED = [6, 9, 2, 0, 7, 2, 1, 3, 9, 2, 0, 1, 5, 3, 9];
// More ways to begin a function of the program: with lists of its own, on its memory, with one that all share.
const MORE = Object.entries({
  'a list of arguments': { by: 'run.apply(null, [9, [v, 1]])' },
  'a memory that is new': { by: 'f.call({ up: M, args: [v] }, v)' },
  'one memory for all': { by: '(M[0] = v, M[1] = 0, f.call(M, v))' },
  'the stack itself': { by: 'f.apply(S, S.splice(0, 1).concat(v))' },
}).flatMap(([name, how]) => [1, 2].map((n) => [`${name} ${n}`, stackVm(CALLED, { ...how, calls: n > 1 ? 'run(0, [6, 11]) + "," + run(0, [7, 2])' : 'run(0, [6, 11])' })])); // prettier-ignore
// Functions that find what they work on in the memory of the interpreter: whether each call begins it anew, whether a
// function inside another one uses it as well, and one that gets the same argument twice. 11 reads the memory, 12 makes
// a function whose list is its arguments.
const READS = 'case 11: S.push(M[C[p++]]); break; case 12: { const at = C[p++]; S.push(function () { return run(at, arguments); }); break; }'; // prettier-ignore
const TWICE = [6, 12, 2, 0, 7, 6, 12, 2, 1, 7, 3, 9];
const BODIES = {
  'reads and writes': [...TWICE, 11, 0, 11, 1, 3, 8, 1, 11, 1, 9],
  'only reads': [...TWICE, 11, 0, 11, 1, 3, 9],
  'calls one that writes': [...TWICE, 11, 0, 6, 22, 11, 1, 7, 3, 11, 1, 9, 11, 0, 1, 2, 3, 8, 1, 11, 1, 9],
  'calls one that reads': [...TWICE, 11, 0, 6, 22, 11, 1, 7, 3, 11, 0, 9, 11, 0, 1, 2, 3, 9],
  'has two arguments': [12, 12, 2, 0, 7, 12, 12, 2, 1, 7, 3, 9, 2, 0, 2, 1, 3, 9],
};
const SET_UP = {
  'all anew': '(M[0] = v, M[1] = 0, f.call(M, v, v))',
  'one entry anew': '(M[0] = v, f.call(M, v, v))',
  'nothing anew': 'f.call(M, v, v)',
  'another object each time': 'f.call({ 0: v, 1: 0 }, v, v)',
};
for (const [body, code] of Object.entries(BODIES))
  for (const [how, by] of Object.entries(SET_UP)) MORE.push([`${body}, ${how}`, stackVm(code, { by, more: READS })]);

test('functions of random VMs begin with the same in Rust', { skip: skip || noCore }, async (t) => {
  await compareLifts(t, 'called', lineOf, foundIn, { more: MORE });
  t.diagnostic(str(SEEN));
  for (const [what, n] of Object.entries(SEEN)) assert.ok(n > 0, `the lifts have none: ${what}`);
});
