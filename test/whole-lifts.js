// Whole lifts, in JavaScript and in Rust: from the trace of a script to what each instruction of its VM did.
import { callSites, dispatchFrom } from '../src/call-sites.js';
import { findDispatch, lift } from '../src/lift.js';
import { LOST } from '../src/vm-states.js';
import { answerOfCore, hasSumsIn, inOrder, sameBoxes } from './lift-of-core.js';
import { beforeOf } from './told-before.js';
import { liftOf, valueOf } from './told-lifts.js';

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
