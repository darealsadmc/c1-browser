// A loop that runs a few instructions a call and goes on at the next call counts them:
// `while (n--) handlers[c[p++]]()`. The count decides when the loop pauses, and nothing else: with every answer the
// same instruction comes next and does the same. So the program is written without it.
import { walk } from './formula.js';

// Two formulas have the same text only if they are the same: JSON knows no undefined, NaN or -0.
const str = (x) => JSON.stringify(x, (_, v) => (isPlain(v) ? v : { [typeof v]: Object.is(v, -0) ? '-0' : String(v) }));
const isPlain = (v) =>
  typeof v === 'number' ? Number.isFinite(v) && !Object.is(v, -0) : v !== undefined && typeof v !== 'bigint';

const variablesIn = (f) => [...walk(f)].filter(([op]) => op === 'var').map(([, name]) => name);
// Whether a formula is made of variables and numbers only.
const isOfVariables = (f) => [...walk(f)].every(([op]) => !OTHERS.has(op));
const OTHERS = new Set(['cell', 'char', 'call', 'result', 'given', 'object', 'op', 'pc', 'next', 'here', 'at', 'to', 'threw', 'fresh', 'closure', 'global', 'invoke']); // prettier-ignore

/** Takes the counts out of the ways of all instructions. `opcodes` as explain() has them. */
export function dropPauses(opcodes, runs) {
  const blocks = [...opcodes.values()].flatMap((o) => [...o.blocks.values()]);
  // What the script reads after a run counts as well.
  const read = runs.flatMap((run) => [...run.outputs.values()].flatMap(variablesIn));
  const counts = countsIn(blocks.map((ways) => ways.filter((w) => w.proven)), new Set(read)); // prettier-ignore
  if (!counts.size) return;
  for (const w of blocks.flat()) Object.assign(w, without(w, counts));
}

const isCount = (counts, f) => {
  const names = variablesIn(f);
  return names.length > 0 && isOfVariables(f) && names.every((name) => counts.has(name));
};
const without = ({ conditions, effects }, counts) => ({
  conditions: conditions.filter(([f]) => !isCount(counts, f)),
  effects: effects.filter((e) => e.target || !counts.has(e.place)),
});

// The variables that decide about nothing but themselves. All that are asked for are taken for such ones at first, with
// those they were made of, `some(k++)`, and each that something else depends on is left out, until nothing speaks
// against the others. `read`: the names of those that are read elsewhere.
function countsIn(blocks, read) {
  const all = blocks.flat();
  const answers = new Map(); // Question -> the answers it had
  for (const [f, answer] of all.flatMap((w) => w.conditions))
    answers.set(str(f), (answers.get(str(f)) ?? new Set()).add(!!answer));
  const asked = all.flatMap((w) => w.conditions.map(([f]) => f)).filter(isOfVariables);
  const counts = new Set(asked.flatMap(variablesIn));
  const made = all.flatMap((w) => w.effects).filter((e) => !e.target);
  for (let size = -1; size !== counts.size;) {
    size = counts.size;
    for (const { place, f } of made) if (counts.has(place)) variablesIn(f).forEach((name) => counts.add(name));
  }
  for (const name of read) counts.delete(name);
  for (let size = -1; size !== counts.size;) {
    size = counts.size;
    const keep = (f) => variablesIn(f).forEach((name) => counts.delete(name));
    // One that always had the same answer can be a limit, and nobody saw what is behind it.
    for (const f of asked) if (isCount(counts, f) && answers.get(str(f)).size < 2) keep(f);
    for (const w of all) {
      const { conditions, effects } = without(w, counts);
      for (const [f] of conditions) keep(f);
      for (const { target, f } of effects) [f, ...(target ?? [])].forEach(keep);
      for (const f of [w.next, w.ends?.returns, ...w.calls.map((c) => c.f)]) if (f) keep(f);
      for (const [f] of w.assumes) keep(f);
    }
    for (const ways of blocks) {
      const left = ways.map((w) => ({ w, ...without(w, counts) }));
      for (const [n, one] of left.entries())
        for (const other of left.slice(n + 1))
          if (!areApart(one, other) && does(one) !== does(other))
            for (const [f] of [...one.w.conditions, ...other.w.conditions]) if (isCount(counts, f)) keep(f);
    }
  }
  return counts;
}
// Whether two ways are told apart by another question.
const areApart = (a, b) => a.conditions.some(([f, x]) => b.conditions.some(([g, y]) => !x !== !y && str(f) === str(g)));
// Everything that a way does, as a text.
const does = ({ w, conditions, effects }) =>
  str([
    [...new Set(conditions.map(([f, answer]) => str([f, !!answer])))].sort(),
    effects.map(({ place, target, f }) => str([target ?? place, f])).sort(),
    w.calls.map((c) => c.f),
    w.next,
    w.ends?.returns ?? w.ends,
  ]);
