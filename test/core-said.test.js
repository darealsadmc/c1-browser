// What a program and its interpreter say before the first instruction runs, in Rust, compared with src/decompile.js:
// objects of the browser, constants in lists, numbers read ahead. random-lifts.js says what can be set.
import { test } from 'node:test';
import { changingLists, globalOf, ofProgram, programSays, readAhead, sameEverywhere } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { UNKNOWN, walk } from '../src/formula.js';
import { Guests } from '../src/guests.js';
import { instructionsOf } from '../src/instructions.js';
import { OTHER, Ref } from '../src/shadow.js';
import { skip as noCore } from './core.js';
import { skip } from './hook.js';
import { compareLifts } from './random-lifts.js';
import { fresh, liftOf, valueOf } from './told-lifts.js';
import { told } from './told-programs.js';

const str = JSON.stringify;
const v = (name) => ['var', name];
const NAMES = ['Math', 'document', 'Uint8Array', 'Temporal', 'other'];
const once = (list) => [...new Map(list.map((f) => [str(f), f])).values()];
const orUnknown = (x) => (x === UNKNOWN ? '?' : valueOf(x));

/** Random numbers that are the same each time */
function numbers(seed) {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 8) % n;
  };
}
/** The same lift with other values in some places, as with another input */
function withOther(lifted, below) {
  const change = (reads) => new Map([...reads].map(([place, x]) => [place, typeof x === 'number' && !below(6) ? x + 1 : x])); // prettier-ignore
  const steps = lifted.steps.map((step) => ({
    ...step,
    stretches: step.stretches.map((s) => ({ ...s, reads: change(s.reads) })),
  }));
  const now = new Map(lifted.steps.map((step, n) => [step, steps[n]]));
  const runs = lifted.runs.map((r) => (r.parent ? { ...r, parent: { ...r.parent, step: now.get(r.parent.step) } } : r));
  return { ...lifted, steps, runs };
}
/**
 * The lift with things that these small VMs do not have: objects of the browser, texts and numbers that the code of the
 * interpreter wrote or read before, and entries of lists that nothing writes to.
 */
function caseOf(lifted, below) {
  const pick = (list) => list[below(list.length)];
  const globals = new Map(lifted.globals);
  const added = new Map([
    ['w.Math', new Ref(90001, 'object')],
    ['w.x', new Ref(90002, 'object')],
    ['alphabet', pick(['abc', 'abd'])],
    ['ahead', below(5)],
    ['far', below(5)],
    ['code', lifted.runs[0].memory],
    [`${lifted.runs[0].memory?.id}.length`, 60],
    ['90001.1', new Ref(90003, 'object')],
    ['90003.4', pick([5, 'a', null, undefined, true])],
    ['90002.0', pick([7, NaN, -0])],
    ['90002.1', 'b'],
    ['90003.length', 5],
    ['90003.1', OTHER],
    ['90003.7', new Ref(90004, 'object')],
    ['90002.7', new Ref(90004, 'object')],
    ['90004.0', 9],
  ]);
  for (const id of [90001, 90002, 90003]) if (below(3)) globals.set(id, pick(NAMES));
  const begun = new Set();
  const steps = lifted.steps.map((step) => {
    const isFirst = !begun.has(step.run);
    begun.add(step.run);
    const [first, ...rest] = step.stretches;
    const again = !isFirst && !below(40) ? [[pick(['alphabet', 'ahead', '90003.4']), 'abc']] : [];
    const wrote = !below(60) ? [pick([...added])] : [];
    const effects = wrote.map(([place, x]) => {
      const [id, key] = place.split('.');
      const target = /^\d/.test(place) ? [['object', `o${id}`], ['num', Number(key)]] : null; // prettier-ignore
      return { place, target, f: ['num', 1], v: x, since: 0 };
    });
    const reads = new Map([...(isFirst ? added : again), ...first.reads]);
    return { ...step, stretches: [{ ...first, reads, effects: [...first.effects, ...effects] }, ...rest] };
  });
  const again = new Map(lifted.steps.map((step, n) => [step, steps[n]]));
  const runs = lifted.runs.map((run) => {
    const some = (places) => new Set([...(places ?? []), ...['alphabet', 'w.Math', '90001.1', '90002.0'].filter(() => below(2))]); // prettier-ignore
    const scopes = new Map(run.scopes);
    for (const name of ['w.Math', 'w.x']) if (below(2)) scopes.set(name, 'global');
    const things = new Map([...run.things, ['o90003', new Ref(90003, 'object')]]);
    if (below(2)) things.set('program', run.memory);
    return {
      ...run,
      ...{ asWritten: some(run.asWritten), asNamed: some(run.asNamed), scopes, things },
      asRead: new Set([...(run.asRead ?? []), ...['ahead', 'far', 'alphabet'].filter(() => below(4))]),
      ...(run.parent && { parent: { ...run.parent, step: again.get(run.parent.step) } }),
    };
  });
  const one = { ...lifted, steps, runs, globals };
  const formulas = steps.flatMap(({ stretches }) =>
    stretches.flatMap((s) => [
      ...s.effects.flatMap((e) => [e.f, ...(e.target ? [['cell', ...e.target]] : [])]),
      ...s.conditions.map(([f]) => f),
    ]),
  );
  const own = ['w.Math', 'w.x', 'alphabet', 'ahead', 'far', 'code'].map(v);
  const entries = [0, 1, 4, 'length'].flatMap((key) => [...own.slice(0, 2), v('code'), ['object', 'o90003']].map((list) => ['cell', list, ['num', key]])); // prettier-ignore
  const held = [v('w.x'), ['object', 'o90003']].map((list) => ['cell', ['cell', list, ['num', 7]], ['num', 0]]);
  const places = formulas.flatMap((f) => [...walk(f)]).filter(([op]) => op === 'var' || op === 'cell');
  const asked = [...entries, ...held, ...own, ...once(places).slice(0, 60)];
  return {
    lifted: one,
    other: below(4) ? withOther(one, below) : null,
    asked,
    own: asked.filter(() => below(3)),
    names: ['program', 'o90003', ...once(asked.filter(([op]) => op === 'var')).map(([, name]) => name)],
  };
}

const CASES = new Map(); // Both sides ask for the case of a lift.
let count = 0;
const caseFor = (lifted) => {
  if (!CASES.has(lifted)) {
    CASES.clear();
    CASES.set(lifted, caseOf(lifted, numbers(++count)));
  }
  return CASES.get(lifted);
};
function lineOf(given) {
  const { lifted, other, asked, own, names } = caseFor(given);
  const more = { asked: asked.map(told), isOwn: own.map(told), variables: names };
  return liftOf(fresh(lifted), { ...more, ...(other && { other: JSON.parse(liftOf(fresh(other))) }) });
}
const SEEN = {};
const see = (what, is) => (SEEN[what] = (SEEN[what] ?? 0) + (is ? 1 : 0));

function foundIn(given) {
  const { lifted, other, asked, own, names } = caseFor(given);
  const guests = new Guests(lifted, 0, other ? [other] : []);
  const explained = explain(lifted);
  const { starts, fixed: tables, run } = instructionsOf(lifted, explained, guests.main.runs, guests);
  const isChanging = changingLists(explained, tables);
  const taken = { assumed: new Map(), rests: new Set() };
  const always = asked.map((f) => {
    const isWritten = f[0] === 'cell' && isChanging(f[1]);
    const known =
      globalOf(f, starts, lifted.globals, taken.rests) ??
      (isWritten ? undefined : (ofProgram(f, starts) ?? sameEverywhere(f, starts, guests.elsewhere, taken)));
    see(known?.[0] === 'num' ? (known[2] ?? 'number') : (known?.[0] ?? 'nothing'), true);
    return [known ? told(known) : null, isWritten];
  });
  const isOwn = (place) => own.some((f) => str(f) === str(place));
  const ahead = [...readAhead(starts, { isOwn })].map(([key, f]) => str([JSON.parse(key)[1], told(f)[1]]));
  const says = programSays({ starts, tables, run, lifted });
  see('ahead', ahead.length);
  return {
    always,
    assumed: [...taken.assumed],
    rests: [...taken.rests],
    ahead: ahead.sort().map((line) => JSON.parse(line)),
    said: names.map((name) => [orUnknown(says.variable(name)), orUnknown(says.object(name))]),
    read: Array.from({ length: 60 }, (_, key) => orUnknown(says.read(run.memory, key))),
  };
}

test('what programs say before they run is the same in Rust', { skip: skip || noCore }, async (t) => {
  await compareLifts(t, 'said', lineOf, foundIn);
  t.diagnostic(str(SEEN));
});
