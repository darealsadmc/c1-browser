// Whole lifts, in JavaScript and in Rust: from the trace of a script to what each instruction of its VM did.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { callSites, dispatchFrom } from '../src/call-sites.js';
import { liftQuestion, wholeQuestion } from '../src/core.js';
import { decodersOf } from '../src/decoders.js';
import { findDispatch, lift } from '../src/lift.js';
import { stepsOf } from '../src/shadow.js';
import { LOST } from '../src/vm-states.js';
import { programOf, tablesOf } from './core.js';
import { beforeOf } from './told-before.js';
import { liftOf, valueOf } from './told-lifts.js';

// What has no order
const SETS =
  'code arrays plain copied handlers listed sites names spoken globals originals makers own workedOut constants unsaid said named ahead known reads began aside evaluated addressed variables lists views places objects programs kinds collections unseen madeBefore'.split(
    ' ',
  );
/** With everything in an order that does not depend on who found it first */
export function inOrder(v) {
  if (Array.isArray(v)) return v.map(inOrder);
  if (!v || typeof v !== 'object') return v;
  // The steps first: when they differ, all else does too
  const all = Object.keys(v).sort((a, b) => (b === 'steps') - (a === 'steps') || (a < b ? -1 : 1));
  const sorted = (name) => {
    const one = inOrder(v[name]);
    const hasOrder = name === 'places' && 'asked' in v; // Those that were held, and not those before the first step
    return one && SETS.includes(name) && !hasOrder ? one.map((entry) => JSON.stringify(entry)).sort() : one;
  };
  return Object.fromEntries(all.map((name) => [name, sorted(name)]));
}
/** The first places at which two lifts differ, as [path, mine, other] */
export function differences(a, b, most = 5, at = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const isBoth = a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b);
  if (!isBoth) return [[at, a, b]];
  const found = [];
  if (Array.isArray(a) && a.length !== b.length) {
    const only = (those, others) => {
      const known = new Set(others.map((one) => JSON.stringify(one)));
      return those.filter((one) => !known.has(JSON.stringify(one)));
    };
    found.push([`only in one of ${at}`, only(a, b), only(b, a)]);
  }
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (found.length >= most) break;
    if (Array.isArray(a) && !(name in a && name in b)) continue;
    found.push(...differences(a[name], b[name], most - found.length, `${at}.${name}`));
  }
  return found;
}
// What only the formulas have, such as the object with the variables that a function changes, has a number above all
// that V8 gave. Where they begin is not the same on both sides, so each gets its place among those that are named.
function sameBoxes(json, from, until) {
  // An object, a name, or the beginning of either, and no number that was held
  const BOX = /("o":|"|\[)(\d{10})(?=[,.}"])(?!,(?:true|false)\])/g;
  const LISTS = /(?<="(?:arrays|plain|copied|listed|code|handlers|given|madeBefore)":\[)[\w,]+/g;
  const boxesIn = (text) => {
    // A number that the program works with looks the same behind a bracket.
    const found = [...text.matchAll(BOX)].filter(([, before]) => before !== '[').map(([, , id]) => id);
    found.push(...[...text.matchAll(LISTS)].flatMap(([ids]) => ids.split(',')));
    return new Set(found.map(Number).filter((id) => id >= from && id < until));
  };
  if (!boxesIn(json).size) return json;
  const all = boxesIn(JSON.stringify({ ...JSON.parse(json), before: null })); // Rust says that of more objects
  const names = new Map([...all].sort((a, b) => a - b).map((id, n) => [`${id}`, 9e15 + n]));
  const called = (id) => names.get(id) ?? id;
  const inList = (ids) => ids.split(',').map(called).join();
  return json.replace(BOX, (whole, before, id) => before + called(id)).replace(LISTS, inList);
}
const LONG = 20_000_000; // Bytes of steps from which on a sum stands for each formula
// What the VM held: every place with all that was written there, and all places at a few steps
function heldOf({ states }) {
  const told = (v) => (v === LOST ? null : [valueOf(v, true)]);
  const known = (one) => (one ? told(one.v) : null);
  const byOf = ({ by }) => (by ? [by.name, by.code?.number ?? -1] : []);
  const write = (one) => one && [one.step, told(one.v), one.how, ...byOf(one)];
  const { length } = states;
  const steps = Array.from({ length }, (_, n) => states.step(n));
  const places = states.places.map(({ key, name, run, first, seen = -1 }, id) => [
    ...[key, name, run, seen, first < 0 ? null : told(states.beginning(id))],
    ...[known(states.end(id)), write(states.writer(id, length - 1)), [...states.history(id)].map(write)],
  ]);
  const at = Array.from({ length: Math.min(length, 8) }, (_, n) => Math.floor((n * length) / 8));
  return {
    steps: steps.map(({ pc, kind, run, at }) => [pc, String(kind), run, at]),
    places,
    asked: at.map((n) => [n, places.map((_, id) => known(states.value(id, n)))]),
  };
}
const hasSumsIn = (records) => stepsOf(records).length > LONG;
/** The lift of the JavaScript, or null. `how`: { formulas }, how many instructions get some */
export function mineOf(records, how = {}, dispatch = findDispatch(records)) {
  return toldLift(dispatch && lift(records, { dispatch, ...how }), hasSumsIn(records));
}
/** The same of a lift that is there already */
export function toldLift(lifted, hasSums = false) {
  const more = lifted && { before: beforeOf(lifted), held: heldOf(lifted), ...readOf(lifted) };
  const text = lifted && liftOf(lifted, more, { hasSums, hasBig: true });
  return text && JSON.parse(sameBoxes(text, 3e9, 4e9));
}
/** The newest copy of each program, and what was read to find each instruction */
export const readOf = ({ programs, steps }) => ({
  programs: [...new Map(programs.map(({ object, elements }) => [object, elements]))].map(([object, elements]) => {
    return { object, numbers: elements.map((n) => valueOf(n)) };
  }),
  read: steps.map(({ read }) => valueOf(read.v)),
});
/**
 * What c1-compare writes for the question of a lift of this trace. `more`: what else belongs into its line, with
 * `other`, the records of another trace. `isRepaired`: also without the faults that the core only has to be compared,
 * see core/src/repairs.rs. `how`: as `both` takes it
 */
export function asked(what, records, { other, ...more } = {}, { isByCalls = false, isRepaired, ...how } = {}) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-whole-'));
  try {
    const files = (of, name) => {
      const [question, steps] = ['question', 'steps'].map((what) => path.join(folder, `${name}${what}`));
      writeFileSync(question, isByCalls ? liftQuestion(of, decodersOf(of), how) : wholeQuestion(of, how));
      writeFileSync(steps, stepsOf(of));
      return { question, steps };
    };
    const [lines, tables] = ['lines', 'tables'].map((name) => path.join(folder, name));
    if (isByCalls) writeFileSync(tables, tablesOf(records));
    const second = other && { other: files(other, 'other-') };
    const from = isByCalls ? { tables } : { whole: 1 };
    writeFileSync(lines, JSON.stringify({ ...files(records, ''), ...from, ...second, ...more }));
    return execFileSync(programOf('c1-compare'), [what, lines], {
      encoding: 'utf8',
      maxBuffer: 1 << 29,
      env: { ...process.env, RUST_BACKTRACE: '1', ...(isRepaired && { C1_REPAIRED: '1' }) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } finally {
    if (!process.env.C1_KEEP) rmSync(folder, { recursive: true });
  }
}
const answerOfCore = (records, how) =>
  asked(
    'lift',
    records,
    { ...(hasSumsIn(records) && { sums: 1 }), ...(how.position && { position: how.position }) },
    how,
  );
/** The lift of the core alone, sorted as both() gives it. `how` as for asked() */
export const liftOfCore = (records, how = {}) =>
  inOrder(JSON.parse(sameBoxes(answerOfCore(records, how), 2 ** 30, 2e9)));
/**
 * { mine, other }: the lift of the JavaScript and the one of the core. `other.fault`: why there is none. `isByCalls`:
 * from the first call that looks like the one that runs the handlers
 */
export function both(records, { isByCalls = false, ...how } = {}) {
  const places = isByCalls ? callSites(records).map((place) => dispatchFrom(place, records)) : [];
  const mine = isByCalls ? mineOf(records, how, places.find(Boolean) ?? null) : mineOf(records, how);
  return inBoth(mine, answerOfCore(records, { isByCalls, ...how }));
}
/** Two lifts as they can be compared. `answer`: what the core wrote of its own */
export function inBoth(mine, answer) {
  const other = JSON.parse(sameBoxes(answer, 2 ** 30, 2e9));
  // The core says it of some more objects than JavaScript was asked about.
  const known = new Set(mine?.before.objects.map(([id]) => id));
  if (other?.before) other.before.objects = other.before.objects.filter(([id]) => known.has(id));
  return { mine: inOrder(mine), other: inOrder(other) };
}
