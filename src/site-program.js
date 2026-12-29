// From a call that looks like the dispatcher of a VM back to the list that its choice was read from.
//
// Formulas for a whole trace of millions of steps take minutes, and the search in src/lift.js forgets them at every
// loop head, so an opcode that a loop puts together from bits has no origin there. Here only the way to a few of the
// calls is walked with formulas: src/step-check.js gives what every place held at the beginning of a stretch, and
// src/shadow.js goes on from there without forgetting anything until the call.
import { Ref, Shadow, stepsOf } from './shadow.js';

const LONGEST = 200_000; // Steps that are walked for one call
const BEHIND = 100; // The last piece before the call is counted only after it
const MOST_NODES = 50_000;
const UNITS = [1, 2, 4, 8, 16, 32]; // Numbers of the position for one entry of the list, such as 8 bits
const NEAR = 8; // Entries that may lie between the position and what is read, at most
const MOST = 0.9;
const HALF = 0.5;

// The numbers at which lists were read for a value: Map number of the list -> { list, addresses }.
function readsOf(node) {
  const lists = new Map();
  const done = new Set();
  const todo = [node];
  while (todo.length && done.size < MOST_NODES) {
    const one = todo.pop();
    if (!one || done.has(one)) continue;
    done.add(one);
    todo.push(...one.args, one.from, one.callee);
    if (one.op !== 'cell') continue;
    const [{ v: list }, { v: address, op }] = one.args;
    if (!(list instanceof Ref) || typeof address !== 'number' || op === 'const') continue;
    if (!lists.has(list.id)) lists.set(list.id, { list, addresses: new Set() });
    lists.get(list.id).addresses.add(address);
  }
  return lists;
}

// What was called, as a formula over what was there when this stretch began.
// `passed`: how many calls of the same place come before it.
function walkTo({ code, offset, target }, { stretch, begun, passed }, now, { records, bytes, check }) {
  if (now - begun > LONGEST) return null;
  const state = check.stateAt(stretch);
  let found = null;
  let left = passed;
  const at = (_, f, i) => {
    if (found || f.code.number !== code || i.offset !== offset || left--) return;
    found = f.regs.get(i.operands[0])?.node ?? null;
  };
  new Shadow(records, { at }).begin(state).run(bytes, now - begun + BEHIND, state.position);
  return found?.v instanceof Ref && found.v.id === target.id ? found : null;
}

// How a position tells the address, `address = position / unit`, or null. Both have to move, and by more than a program
// could reach from one place.
function relationOf(pairs) {
  const all = pairs.flatMap(({ addresses }) => [...addresses]);
  if (Math.max(...all) - Math.min(...all) <= NEAR) return null;
  const isNear = (unit) => (pair) => {
    const own = [...pair.addresses];
    return own.some((address) => Math.abs(address - Math.floor(pair.position / unit)) <= NEAR);
  };
  const known = pairs.filter(({ position }) => typeof position === 'number');
  if (known.length < pairs.length * MOST) return null;
  const fits = UNITS.map((unit) => ({ unit, count: known.filter(isNear(unit)).length }));
  const best = fits.reduce((a, b) => (b.count > a.count ? b : a));
  return best.count >= pairs.length * MOST ? { unit: best.unit, count: best.count } : null;
}

/**
 * `samples` are calls of one place: { code, offset, target, near, wide, now, values }, with two stretches to begin at
 * and the numbers of that moment. `place` is the position. Gives { list, kind, tried, calls, addresses, first, last,
 * unit, fits }: the list that most of these calls depend on, at how many addresses, and with `unit` how many numbers of
 * the position there are for one entry. It `fits` in so many calls. Null if there is no such list.
 */
export function listBehind(samples, place, { records, bytes = stepsOf(records), check }) {
  const seen = (start) => {
    const lists = new Map();
    for (const sample of samples) {
      const node = walkTo(sample, sample[start], sample.now, { records, bytes, check });
      if (!node) continue;
      for (const [id, { list, addresses }] of readsOf(node)) {
        if (!lists.has(id)) lists.set(id, { list, pairs: [] });
        lists.get(id).pairs.push({ addresses, position: sample.values.get(place) });
      }
    }
    const usual = [...lists.values()].filter(({ pairs }) => pairs.length >= samples.length * HALF);
    const told = usual.map((one) => ({ ...one, relation: relationOf(one.pairs) }));
    return told.find(({ relation }) => relation) ?? null;
  };
  // Most loops read the opcode in the same round as they call its handler, and some in the one before.
  const best = seen('near') ?? seen('wide');
  if (!best) return null;
  const { list, pairs, relation } = best;
  const all = new Set(pairs.flatMap(({ addresses }) => [...addresses]));
  return {
    list: `#${list.id}`,
    kind: list.what,
    tried: samples.length,
    calls: pairs.length,
    addresses: all.size,
    first: Math.min(...all),
    last: Math.max(...all),
    unit: relation.unit,
    fits: relation.count,
  };
}
