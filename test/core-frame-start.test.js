// What an interpreter began a program with, as far as the frames of its calls go by it, in Rust, compared with
// src/frame-start.js on the lifts of random VMs. What the walk saw before is made up: random-lifts.js says what can be
// set.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explain } from '../src/explain.js';
import { FrameStart } from '../src/frame-start.js';
import { Guests } from '../src/guests.js';
import { instructionsOf } from '../src/instructions.js';
import { OTHER, Ref } from '../src/shadow.js';
import { skip as noCore } from './built-core.js';
import { skip } from './hook.js';
import { compareLifts, randomFrom } from './random-lifts.js';
import { fresh, liftOf, valueOf } from './told-lifts.js';

const SEEN = {};
const add = (name, n = 1) => (SEEN[name] = (SEEN[name] ?? 0) + n);
const MADE = [
  ...[92001, 92002, 92003, 92004].map((id) => new Ref(id, 'object')),
  ...[92005, 92006, 92007].map((id) => new Ref(id, 'Array')),
  new Ref(92008, 'function', '4:120'),
];
const KEYS = ['0', '1', '2', 'length', 'up', 'name'];
const TEXTS = ['a', 'up', '1', 'x'.repeat(200), 'x'.repeat(201)];
const PLAIN = [0, 7, -0, NaN, ...TEXTS, null, undefined, true, OTHER];
const FLAGS = ['isOwn', 'isOfCode', 'isSaid', 'isChosen', 'isFixed', 'isWritten'];
const PASSED = [false, true, 'early'];

/** The lift with objects in one another, and what the walk could have seen before it */
function caseOf(lifted, below) {
  const pick = (list) => list[below(list.length)];
  const some = () => (below(3) ? pick(MADE) : pick(PLAIN));
  const [{ memory }] = lifted.runs;
  const extra = [...(below(9) ? [] : [memory]), ...MADE];
  // The walk has one of these for each object, and random changes can bring a second one.
  const objects = new Map([memory, ...MADE].map((v) => [v?.id, v]));
  const once = (v) => (v instanceof Ref ? objects.getOrInsert(v.id, v) : v);
  const eachOnce = (all) => new Map([...all].map(([name, v]) => [name, once(v)]));
  const begun = new Set();
  const steps = lifted.steps.map((step) => {
    const [first, ...rest] = step.stretches;
    const reads = new Map();
    if (!begun.has(step.run)) {
      for (const name of ['f1.x', 'f1.y', 'c9.z']) if (below(3)) reads.set(name, some());
      for (let left = 4 + below(14); left; left--) reads.set(`${pick(extra).id}.${pick(KEYS)}`, some());
      if (!below(6)) reads.set('global.up', some());
    }
    begun.add(step.run);
    const all = [{ ...first, reads: new Map([...reads, ...first.reads]) }, ...rest];
    return { ...step, stretches: all.map((s) => ({ ...s, reads: eachOnce(s.reads) })) };
  });
  const begins = below(2)
    ? [
        ['made', some()],
        ['f1.x', some()],
      ]
    : [];
  const now = new Map(lifted.steps.map((step, n) => [step, steps[n]]));
  const runs = lifted.runs.map((run) => {
    const scopes = new Map(run.scopes);
    if (below(2)) scopes.set('c9.z', pick(['c9', 'global', 92001]));
    const things = new Map(run.things);
    for (const v of MADE) if (!below(6) || begins.some(([, one]) => one === v)) things.set(`o${v.id}`, v);
    return {
      ...run,
      ...{ scopes, things: eachOnce(things) },
      values: below(4) ? run.values?.map(once) : [undefined, pick(MADE)],
      ...(run.parent && { parent: { ...run.parent, step: now.get(run.parent.step) } }),
    };
  });
  const reads = steps.flatMap((step) => step.stretches.flatMap((s) => [...s.reads]));
  const ids = [...new Set([...MADE, ...reads.map(([, v]) => v).filter((v) => v instanceof Ref)].map(({ id }) => id))];
  const names = ['c9.z', 'c9.x', 'global.z', '92001.z', ...reads.map(([place]) => place).filter(Boolean)];
  const listed = MADE.filter(() => !below(9)).map(({ id }) => id);
  const flagsOf = () => FLAGS.filter(() => below(2));
  return {
    lifted: { ...lifted, steps, runs, listed: new Set([...(lifted.listed ?? []), ...listed]) },
    places: new Map([...new Set(names)].map((place) => [place, flagsOf()])),
    objects: new Map(
      ids.map((id) => [
        id,
        {
          ...{ made: below(5) > 0, picked: !below(6), passed: pick([0, 0, 0, 1, 2, 2]), setUp: !!below(2) },
          ...{ map: !below(3), literal: !below(3), lost: !below(6) },
        },
      ]),
    ),
    isDecided: !below(3),
    begins,
  }; // prettier-ignore
}
/** What src/before-run.js answers */
function beforeOf({ places, objects: given, isDecided }) {
  const objects = new Map([...given].map(([id, one]) => [id, { ...one }]));
  const about = (id) => objects.get(Number(id)) ?? {};
  const holderOf = (place) => /^\d+(?=\.)/.exec(place ?? '')?.[0];
  const is = (name, place) => !!places.get(place)?.includes(name);
  const inLiteral = (place) => !is('isWritten', place) && !!about(holderOf(place)).literal;
  return {
    isOwn: (place) => is('isOwn', place) || inLiteral(place),
    isOfCode: (place) => is('isOfCode', place),
    isSaid: (place) => is('isSaid', place) || inLiteral(place),
    isChosen: (place) => is('isChosen', place),
    isFixed: (place) => (inLiteral(place) ? !isDecided : is('isFixed', place)),
    isPicked: ({ id }) => !!about(id).picked,
    isPassed: ({ id }) => PASSED[about(id).passed ?? 0],
    isSetUpWith: ({ id }) => !!about(id).setUp,
    isMade: ({ id }) => !!about(id).made,
    isEmptyMap: (id) => !!about(id).map,
    finds(place, v) {
      const [own, around] = [about(v?.id), about(holderOf(place))];
      if (!(v instanceof Ref) || own.made || own.lost || !inLiteral(place)) return false;
      const passed = [own.passed, around.passed];
      Object.assign(own, { made: true, literal: true, picked: own.picked || around.picked });
      Object.assign(own, { passed: passed.includes(1) ? 1 : Math.max(...passed), setUp: own.setUp && around.setUp });
      return true;
    },
  };
}

const CASES = new Map(); // Both sides ask for the case of a lift.
let count = 0;
function caseFor(given) {
  if (!CASES.has(given)) {
    CASES.clear();
    CASES.set(given, caseOf(given, randomFrom(++count)));
  }
  return CASES.get(given);
}
const lineOf = (given) => {
  const { lifted, places, objects, isDecided, begins } = caseFor(given);
  return liftOf(fresh(lifted), {
    before: {
      ...{ places: [...places], decided: isDecided },
      objects: [...objects].map(([id, one]) => [id, Object.keys(one).filter((name) => one[name] === true), one.passed]),
    },
    begins: begins.map(([name, v]) => [name, valueOf(v)]),
  });
};
const toldFound = (found) =>
  found && [
    ...[found.list === undefined ? null : Number(found.list), !!found.isTaken],
    'value' in found ? valueOf(found.value) : '?',
    ...[!!found.isSaid, !!found.isSure, !!found.isGiven],
  ];
function foundIn(given) {
  const one = caseFor(given);
  const { lifted, begins, objects } = one;
  const guests = new Guests(lifted, 0);
  const [begun] = instructionsOf(lifted, explain(lifted), guests.main.runs, guests).starts;
  const start = new FrameStart(begun, guests, { before: beforeOf(one), listed: lifted.listed, picked: new Set() });
  const { variables, cells } = begun.initial;
  const split = (place) => [place.slice(0, place.indexOf('.')), place.slice(place.indexOf('.') + 1)];
  const entries = [...cells.keys()].filter((place) => /^\d/.test(place)).sort();
  const told = (all) => all.map((found) => toldFound(found) ?? null);
  const out = [
    told([...variables.keys(), 'nothing'].sort().map((name) => start.variable(name))),
    told(entries.map((place) => start.slot(...split(place)))),
    [...begun.run.things.keys()].sort().map((name) => Number(start.object(name) ?? -1)),
    [...objects.keys()].map((id) => [...start.reachedFrom(String(id))].map(Number)),
    [...objects.keys()].map((id) => start.isMap(String(id))),
  ];
  for (const [name, v] of begins) variables.set(name, v);
  const said = entries.map((place) => {
    const [id, key] = split(place);
    const v = start.saidIn(new Ref(Number(id), 'object'), key);
    return v === undefined ? '?' : valueOf(v);
  });
  for (const found of [...out[0], ...out[1]].filter(Boolean)) {
    const [list, isTaken, , isSaid, isSure, isGiven] = found;
    add(list !== null ? (isTaken ? 'taken lists' : 'lists') : isSure ? 'sure' : isGiven ? 'given' : isSaid ? 'said' : 'own'); // prettier-ignore
  }
  add('objects', out[2].filter((id) => id >= 0).length);
  add('reached', out[3].filter((all) => all.length > 2).length);
  add('constants', said.filter((v) => v !== '?').length);
  return [...out, said];
}

test('random VMs begin with the same memory in Rust', { skip: skip || noCore }, async (t) => {
  await compareLifts(t, 'frame-start', lineOf, foundIn);
  t.diagnostic(JSON.stringify(SEEN));
  for (const [what, n] of Object.entries(SEEN)) assert.ok(n > 0, `the lifts have none: ${what}`);
});
