// Lifts a VM from some of its instructions. Large VMs repeat: of 5,564 instructions in 26 million steps of one that was
// measured, 1,901 went a way of their own, and all of them together are made of 506 ways through functions. Each of
// both is read here: every way through a function some times, the short instructions first, and then an instruction of
// every way that none of those went. src/instruction-ways.js says what counts as one way.
//
// What it gives has these instructions and no others, so it says what the handlers do. It is no program: what lay
// between them is not in it. Nothing in C1 uses it yet.
//
// Some of what the whole walk says hangs on the order of all instructions: whether a counter can hold a text, and
// whether an input gets into the program. src/possible-flows.js recognises the programs for which that can be, and they
// have to be read as a whole.
import { InputWalk } from './input-walk.js';
import { instructionWays, picksOf } from './instruction-ways.js';
import { lift } from './lift.js';
import { codesOf } from './shadow.js';

const EACH = 3; // Times that each way through a function is read. One alone can prove nothing wrong

/** Few numbers of `made` that have each of its entries `each` times, as far as there are so many. `costs`: of each. */
export function coverOf(made, costs, each = EACH) {
  const left = new Map(); // Entry -> how often it is still wanted
  const having = new Map(); // Entry -> which have it
  for (const [k, entries] of made.entries()) {
    for (const entry of entries) {
      if (!having.has(entry)) having.set(entry, []);
      having.get(entry).push(k);
      left.set(entry, Math.min(each, having.get(entry).length));
    }
  }
  const gain = made.map((entries) => entries.size);
  const taken = new Set();
  for (;;) {
    let best = -1;
    for (const [k, n] of gain.entries()) {
      if (n && !taken.has(k) && (best < 0 || n * costs[best] > gain[best] * costs[k])) best = k;
    }
    if (best < 0) return [...taken].sort((a, b) => a - b);
    taken.add(best);
    for (const entry of made[best]) {
      if (!left.get(entry)) continue;
      left.set(entry, left.get(entry) - 1);
      if (!left.get(entry)) for (const k of having.get(entry)) gain[k]--;
    }
  }
}

/** The chosen ones, and the cheapest one of each way that none of them went. `of`: the way of each instruction. */
export function withEveryWay(chosen, of, costs) {
  const seen = new Set(chosen.map((k) => of[k]));
  const cheapest = new Map();
  for (const [k, way] of of.entries()) {
    if (!seen.has(way) && !(costs[cheapest.get(way)] <= costs[k])) cheapest.set(way, k);
  }
  return [...chosen, ...cheapest.values()].sort((a, b) => a - b);
}

/**
 * [[first, last]]: the wanted instructions with what is read before them, those that lie close together as one.
 * `before` and `last` as src/instruction-ways.js gives them.
 */
export function rangesOf(wanted, { before, last: lastOf }) {
  const ranges = [];
  for (const [first, last] of wanted.map((k) => [Math.max(0, before[k]), lastOf[k]]).sort(([a], [b]) => a - b)) {
    const range = ranges.at(-1);
    if (range && first <= range[1] + 1) range[1] = Math.max(range[1], last);
    else ranges.push([first, last]);
  }
  return ranges;
}

/** Where the inputs went, of all steps: see InputWalk. `runs`: of what was lifted, for what the programs are. */
export function inputsOf(records, dispatch, runs, options) {
  const programs = new Set(runs.map(({ program }) => program));
  return new InputWalk(records, {
    picks: picksOf(codesOf(records), dispatch),
    programs,
    code: dispatch.code,
    ...options,
  }).run();
}

/**
 * { lifted, visits, read }: what src/explain.js takes, how many instructions there are, and how many of them were read.
 * Null if a few instructions cannot tell what the whole walk would say. `evenUnsure`: also then, to compare the two.
 */
export function liftByWays(records, dispatch, { each, ...options } = {}) {
  // The whole walk leaves out calls that decode a program, with everything in them. The index knows nothing of that.
  if (!dispatch.plain && !options.evenUnsure) return null;
  // What an earlier part has decoded and remembered is not known in a later one.
  if (dispatch.memories) return null;
  const { of, check, picking, behind, calledBy, ...around } = instructionWays(records, dispatch);
  if (!picking.length) return null;
  const { position, stretches, way } = check;
  const endOf = (k) => (k + 1 < picking.length ? behind(k + 1) : Infinity);
  // The same way through a function counts for each handler: what picked it, and what that called.
  const made = picking.map((from, k) => {
    const handler = `${way[from]} ${calledBy(k)}`;
    const all = way.slice(from, (picking[k + 1] ?? stretches - 1) + 1);
    return new Set(Array.from(all, (w) => `${handler} ${w}`));
  });
  const costs = picking.map((from, k) => 1 + Math.min(endOf(k), position[stretches - 1]) - position[from]);
  // The first one is always read, together with all that came before the VM: what it was given is known from there.
  const wanted = withEveryWay(coverOf(made, costs, each), of, costs);
  const ranges = rangesOf([...new Set([0, ...wanted])], around);
  const parts = {
    isUnwritten: around.isUnwritten,
    inputsOf: (runs) => inputsOf(records, dispatch, runs),
    *[Symbol.iterator]() {
      const [[, last], ...others] = ranges;
      yield { state: check.beginning, end: endOf(last) };
      let n = 0;
      for (const state of check.statesAt(others.map(([first]) => picking[first])))
        yield { state, end: endOf(others[n++][1]) };
    },
  };
  const read = ranges.reduce((sum, [first, last]) => sum + last - first + 1, 0);
  const lifted = lift(records, { ...options, dispatch, parts });
  return lifted && { lifted, visits: of.length, read };
}
