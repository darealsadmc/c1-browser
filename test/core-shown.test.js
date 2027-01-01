// What C1 shows of a program in Rust, compared with the JavaScript: its rows, its opcodes, the blocks of its graph,
// what the VM is for, and what a second recording says of the formulas. Every run that no other one started is asked
// for. random-lifts.js says what can be set.
import { test } from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { explain } from '../src/explain.js';
import { skip as noCore } from './built-core.js';
import { HOSTILE, INSIDE } from './frame-forms.js';
import { skip } from './hook.js';
import { withOther } from './lift-changes.js';
import { compareLifts, OTHER_FUNCTIONS, randomFrom } from './random-lifts.js';
import { beforeOf } from './told-before.js';
import { functionsIn } from './told-code.js';
import { fresh, liftOf } from './told-lifts.js';
import { aroundOf, followedIn, SEEN, shownOf, topsOf } from './told-shown.js';
import { readOf } from './whole-lifts.js';

const str = JSON.stringify;

// A handler that was made while the VM ran, with a name, with a text and without
const madeIn = ({ steps }, n) => {
  const [step, later] = [steps[n % steps.length], steps[(n * 7) % steps.length]];
  const by = { code: 3, name: ['', 'make', 'größer'][n % 3], script: 4, offset: 12 };
  const text = [undefined, 'return 1', `${'long '.repeat(99)}é漢 and more`][(n >> 1) % 3];
  const during = { step: 0, opcode: step.kind, pc: step.pc };
  return n % 4 ? [] : [{ opcode: later.opcode, code: '4:120', text, at: step.at, by, during }];
};
// Objects of the browser where the VM has others
const GLOBALS = ['navigator', 'document', 'window', 'performance', 'screen', 'crypto', 'Math'];
const globalsIn = ({ steps, globals }, next) => {
  const holdersOf = (places) => new Set(places.map((place) => /^(\d+)\./.exec(place ?? '')?.[1]).filter(Boolean));
  const stretches = steps.flatMap((s) => s.stretches);
  const written = holdersOf(stretches.flatMap((s) => s.effects.map((e) => e.place))); // Lists of the VM itself
  const ids = [...holdersOf(stretches.flatMap((s) => [...s.reads.keys()]))].filter((id) => !written.has(id));
  const more = ids.filter(() => next(3) === 0).map((id) => [Number(id), GLOBALS[next(GLOBALS.length)]]);
  return new Map([...globals, ...more]);
};
const NAMES =
  'userAgent toDataURL getContext sendBeacon fillRect addEventListener onkeydown now hardwareConcurrency'.split(' ');
// What is read there has names that a browser knows.
const named = (lifted, globals, next) => {
  const names = new Map();
  const nameOf = (place) => {
    const [, id, key] = /^(\d+)\.(\d+)$/.exec(place ?? '') ?? [];
    if (!globals.has(Number(id)) || Number(id) === lifted.runs[0].program) return place;
    if (!names.has(place)) names.set(place, `${id}.${key % 4 ? NAMES[next(NAMES.length)] : key}`);
    return names.get(place);
  };
  const renamed = (s) => ({ ...s, reads: new Map([...s.reads].map(([place, v]) => [nameOf(place), v])) });
  const now = new Map(lifted.steps.map((step) => [step, { ...step, stretches: step.stretches.map(renamed) }]));
  const calledAt = ({ parent, ...run }) => ({ ...run, parent: parent && { ...parent, step: now.get(parent.step) } });
  return { steps: [...now.values()], runs: lifted.runs.map(calledAt) };
};
const varied = (lifted) => {
  const n = lifted.steps.length + lifted.steps.at(-1).pc;
  const next = randomFrom(n);
  const all = { ...lifted, made: madeIn(lifted, n) };
  if (n % 3 || !lifted.globals) return fresh(all);
  const globals = globalsIn(lifted, next);
  return fresh({ ...all, globals, ...named(lifted, globals, next) });
};
const otherOf = (lifted) => fresh(withOther(lifted, randomFrom(lifted.steps.length)));

const lineOf = (given) => {
  const lifted = varied(given);
  const line = liftOf(lifted, {
    ...readOf(lifted),
    others: [JSON.parse(liftOf(otherOf(lifted)))],
    before: beforeOf(lifted, true),
  });
  const more = { functions: functionsIn(line, lifted), tops: topsOf(lifted), followed: followedIn(lifted) };
  return `${line.slice(0, -1)},${str({ ...more, around: aroundOf(lifted) }).slice(1)}`;
};
function foundIn(given) {
  const lifted = varied(given);
  return shownOf(lifted, explain(lifted), [otherOf(lifted)]);
}

const MORE = [...OTHER_FUNCTIONS];
for (const [name, source] of Object.entries({ ...HOSTILE, ...INSIDE })) MORE.push([name, `${source}\nf(7);`]);
for (const name of ['merged/fnv1a', 'nested/fnv1a', 'forms/bound']) {
  const { script, seen } = caseNamed(name).load();
  MORE.push([name, script(seen)]);
}

// Conditions deeper than the core puts into each other, see DEEP in test/core-program.test.js
const DEEP = ['nested/fnv1a/15'];
test('C1 shows the same of random VMs in Rust', { skip: skip || noCore }, async (t) => {
  await compareLifts(t, 'shown', lineOf, foundIn, { more: MORE, withCopy: true, known: DEEP });
  t.diagnostic(str(SEEN));
});
