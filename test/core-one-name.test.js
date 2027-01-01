// The one name of each object of a VM in Rust, compared with src/one-name.js on random lifts whose objects go from
// variable to variable. `C1_SEED` and `C1_COUNT` choose others.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomFrom } from '../src/chosen-inputs.js';
import { num } from '../src/flow.js';
import { giveOneName, nameOutputs } from '../src/one-name.js';
import { OTHER, Ref } from '../src/shadow.js';
import { answersOf, skip } from './core.js';
import { liftOf, valueOf } from './told-lifts.js';
import { told, toldText } from './told-programs.js';

const [SEED, COUNT] = [Number(process.env.C1_SEED ?? 1), Number(process.env.C1_COUNT ?? 2000)];
const LISTS = Array.from({ length: 4 }, (_, n) => new Ref(n + 1, 'array', ''));
LISTS.push(Object.assign(new Ref(5, 'text', 'abc'), { length: 900 }));
const PLAIN = [0, -0, 7, 'text', undefined, null, true, OTHER];
// Variables that nobody writes, as a rule, and names that only look like registers
const HOMES = ['c1.list', 'c2.2', 'global.page', 'c3.a', 'pc', 'f.r1', 'f7', 'xf1.r0'];
const REGISTERS = [1, 2, 13].flatMap((code) => ['r0', 'r1', 'a0'].map((name) => `f${code}.${name}`));

/** What src/lift.js knows of a few steps, before its objects have one name */
function liftFrom(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const rarely = () => !below(40);
  const count = 1 + below(3);
  const homes = HOMES.filter(() => below(3)).concat('c9.last');
  // What each of them holds in each run
  const holds = new Map(homes.map((name) => [name, Array.from({ length: count }, () => any(LISTS))]));
  const homeOf = new Map(REGISTERS.map((name) => [name, any(homes)]));
  const heldIn = (name, run) => (rarely() ? any([...LISTS, ...PLAIN]) : holds.get(homeOf.get(name) ?? name)[run]);
  const names = [...homes, ...REGISTERS];
  const formulas = names.map((name) => ['var', name]);
  formulas.push(num(3), ['op', 1], ['here'], num(any(names))); // The last is a text that reads like a name
  for (let n = 0; n < 12; n++)
    formulas.push(any([() => ['cell', any(formulas), any(formulas)], () => ['+', any(formulas), any(formulas)]])());
  const stretch = (run) => {
    const [reads, effects, known] = [new Map(), [], new Map()];
    for (const name of names) {
      if (below(4)) continue;
      const v = heldIn(name, run);
      reads.set(name, v);
      if (!below(3) && v instanceof Ref) known.set(JSON.stringify(['invoke', ['var', name], below(2)]), v.id);
    }
    if (!below(3)) reads.set(`${1 + below(4)}.${any([0, 1, 'size'])}`, any(LISTS));
    for (let n = below(5); n > 0; n--) {
      const place = any(REGISTERS);
      const home = homeOf.get(place);
      const from = any([home, ...REGISTERS.filter((name) => homeOf.get(name) === home)]);
      const f = rarely() ? any(formulas) : [rarely() ? 'num' : 'var', from];
      effects.push({ place, target: null, f, v: heldIn(place, run) });
    }
    if (rarely()) effects.push({ place: any(homes), target: null, f: any(formulas), v: any(LISTS) });
    for (let n = below(3); n > 0; n--) {
      const [name, key] = [any(names), below(2)];
      const target = [below(5) ? ['var', name] : any(formulas), num(key)];
      effects.push({ place: `${1 + below(3)}.${key}`, target, f: any(formulas), v: any(PLAIN) });
    }
    return {
      ...{ at: 'start', path: '', reads, effects, known, aside: [] },
      conditions: Array.from({ length: below(2) }, () => [any(formulas), true]),
      aliases: Array.from({ length: below(2) }, () => [any(formulas), true, false, false]),
      calls: Array.from({ length: below(2) }, () => ({ f: any(formulas), v: 1 })),
      next: below(2) ? any(formulas) : null,
      here: below(2) ? any(formulas) : null,
      ends: any([null, 'start', { returns: any(formulas) }]),
    };
  };
  const steps = Array.from({ length: 1 + below(8) }, (_, n) => {
    const run = below(count);
    return {
      kind: 1,
      opcode: 1,
      pc: n,
      run,
      at: n,
      stretches: Array.from({ length: 1 + below(2) }, () => stretch(run)),
    };
  });
  const runs = Array.from({ length: count }, (_, index) => {
    const places = [1, 2, 3].flatMap((id) => [`${id}.0`, `${id}.1`]).filter(() => !below(3));
    const outputs = new Map(places.map((place) => [place, ['cell', any(formulas), num(Number(place.at(-1)))]]));
    return { index, memory: LISTS[0], things: new Map(), outputs, entry: 0 };
  });
  return { steps, runs, dispatch: {} };
}

const lineOf = (lift) => {
  const left = lift.runs.map(({ outputs }) => [...outputs].map(([place, f]) => [place, told(f)]));
  return JSON.parse(liftOf(lift, { left }));
};
const maybe = (f) => (f ? told(f) : null);
const inOrder = (all) => all.map((one) => JSON.stringify(one)).sort().map((one) => JSON.parse(one)); // prettier-ignore
const stretchOf = (s) => [
  s.conditions.map(([f, answer]) => [told(f), answer]),
  s.aliases.map(([f]) => told(f)),
  s.effects.map(({ place, target, f, v }) => [place, maybe(target), told(f), valueOf(v)]),
  s.calls.map(({ f }) => told(f)),
  [s.next, s.here, s.ends?.returns].map(maybe),
  [...s.reads].map(([place, v]) => [place, valueOf(v)]),
  inOrder([...s.known].map(([text, v]) => [toldText(text), valueOf(v)])),
];
function fromJavaScript({ steps, runs }) {
  const names = giveOneName(steps);
  const before = JSON.stringify(runs.map(({ outputs }) => [...outputs]));
  nameOutputs(steps, runs);
  const outputs = runs.map((run) => [...run.outputs.values()].map(told));
  return {
    all: [[...names], steps.map((step) => step.stretches.map(stretchOf)), outputs],
    isOutputNamed: before !== JSON.stringify(runs.map((run) => [...run.outputs])),
  };
}

test('one object has the same name in Rust', { skip }, (t) => {
  const lifts = Array.from({ length: COUNT }, (_, n) => liftFrom(SEED + n));
  const says = answersOf('one-name', lifts.map(lineOf));
  assert.equal(says.length, COUNT);
  let [some, renamed, outputs] = [0, 0, 0];
  for (const [n, lift] of lifts.entries()) {
    const { all, isOutputNamed } = fromJavaScript(lift);
    assert.deepEqual(says[n], JSON.parse(JSON.stringify(all)), `lift ${SEED + n}`);
    if (all[0].length) some++;
    renamed += all[0].length;
    if (isOutputNamed) outputs++;
  }
  t.diagnostic(`${COUNT} lifts, ${some} with new names, ${renamed} of them, ${outputs} with an output that got one`);
  assert.ok(some > COUNT / 4 && outputs > COUNT / 8);
});
