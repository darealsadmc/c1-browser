// The walk of the core on random programs, see walk-programs.js: what stays known behind a cut or is set aside, what
// lies in a list that is handed over as a whole, and a walk that begins in the middle. `C1_SEED` and `C1_COUNT` choose
// other programs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shadow, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { compared, FOR_PROGRAMS, partsOf, WAYS } from './core-walk.js';
import { skip as noHook } from './hook.js';
import { skip as noBigInts } from './with-big-ints.js';
import { bigIntsOf, endedOf, keepsOf, manyPlacesOf, middlesOf, placesOf } from './walk-programs.js';

const skip = noCore || noHook;
const [SEED, COUNT] = [Number(process.env.C1_SEED ?? 1), Number(process.env.C1_COUNT ?? 24)];
const all = { ...WAYS, ...FOR_PROGRAMS };
const KEPT = ['with some formulas kept', 'with some formulas of parts kept'];
const MIDDLE = ['from the middle', 'as for parts from the middle'];

/** Asks both sides, and gives how often each eye told something. */
function heardIn(records, ways, name, places) {
  const heard = {};
  for (const way of ways) {
    const { isEqual, eye, step, lines, core, script } = compared(records, all[way], { places });
    assert.ok(isEqual, `${name}, ${way}: ${eye} in step ${step}\n${JSON.stringify(lines, null, 1)}`);
    assert.ok(!core.fault, `${name}, ${way}: ${JSON.stringify(core.fault)}`);
    for (const [name, count] of Object.entries(script.heard)) heard[name] = (heard[name] ?? 0) + count;
  }
  return heard;
}
/** How many places were written, and how often something was a BigInt: whether a program is what it was written for */
function countsOf(records) {
  const places = new Set();
  let big = 0;
  const saw = ({ v }) => (big += typeof v === 'bigint');
  const eyes = { write: (cell, node) => (places.add(cell), saw(node)), put: (_, __, node) => saw(node) };
  new Shadow(records, eyes).run(stepsOf(records));
  return { places: places.size, big };
}
const seeds = (count) => Array.from({ length: count }, (_, n) => SEED + n);

test('what stays known behind a cut, and what a list holds', { skip }, async () => {
  const sum = { contents: 0, unseen: 0 };
  for (const seed of seeds(COUNT)) {
    const [records] = await traceOf(keepsOf(seed));
    const heard = heardIn(records, KEPT, `program ${seed}`);
    for (const eye of Object.keys(sum)) sum[eye] += heard[eye] ?? 0;
  }
  if (COUNT >= 24) assert.ok(sum.contents > 100 && sum.unseen > 40, JSON.stringify(sum));
});
test('more places than a walk keeps the formulas of', { skip }, async () => {
  for (const seed of seeds(Math.ceil(COUNT / 24))) {
    const [records] = await traceOf(manyPlacesOf(seed));
    assert.ok(countsOf(records).places > 50_000, `program ${seed}`);
    heardIn(records, KEPT.slice(0, 1), `program ${seed}`);
  }
});
test('as many entries as are told of all lists together', { skip }, async () => {
  const [records] = await traceOf(`const all = []; let s = 0; for (let i = 0; i < 4994; i++) all[i] = i;
    for (let i = 0; i < 24; i++) { s += [[i], all].indexOf(0); if (i % 3 === 2) all.push(i); else if (i % 3) s++; } s;`);
  assert.ok(heardIn(records, KEPT, 'lists').contents > 16);
});
test('calculations with BigInts', { skip: skip || noBigInts }, async () => {
  for (const seed of seeds(COUNT)) {
    const [records] = await traceOf(bigIntsOf(seed));
    assert.ok(countsOf(records).big > 9, `program ${seed} has hardly a BigInt`);
    heardIn(records, ['as one piece', 'cut anywhere', 'as for a program', KEPT[0]], `program ${seed}`);
  }
});
test('a walk from the middle', { skip }, async () => {
  const seen = { waits: 0, runs: 0, ghosts: 0 };
  for (const seed of seeds(COUNT)) {
    const [records] = await traceOf(middlesOf(seed));
    const places = placesOf(seed);
    heardIn(records, MIDDLE, `program ${seed}`, places);
    for (const { state } of partsOf(records, stepsOf(records), places)) {
      seen.waits += state.suspended.length;
      seen.runs += state.frames.length > 1;
      seen.ghosts += state.ghosts + state.frames.reduce((sum, { ghosts }) => sum + ghosts, 0);
    }
  }
  if (COUNT >= 24) assert.ok(seen.waits > 20 && seen.runs > 20, JSON.stringify(seen));
  if (process.env.C1_TELL) console.log(seen);
});
test('a walk from the middle, with functions that ended between those that run', { skip }, async () => {
  let between = 0;
  for (const seed of seeds(COUNT)) {
    const [records] = await traceOf(endedOf(seed));
    const places = placesOf(seed);
    heardIn(records, MIDDLE, `program ${seed}`, places);
    for (const { state } of partsOf(records, stepsOf(records), places))
      between += state.frames.slice(1).some(({ ghosts }) => ghosts);
  }
  assert.ok(between > COUNT / 4, `${between} walks`);
});
