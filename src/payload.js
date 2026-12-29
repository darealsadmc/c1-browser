// From the text a script sent to the readings in each of its fields, and to the instructions of the VM that made them.
//
// Three things that are known apart are put together here: which characters of the text came from which reading and in
// which steps of V8 (src/taint.js), which instruction of the VM ran in which step (src/lift.js), and where the fields
// are (src/text-fields.js).
import { follow, threadsOf } from './taint.js';
import { placesOfFields } from './text-fields.js';

const WAYS_OUT = /(fetch|sendBeacon|send|open|set \w+|Request|Blob|postMessage)$/;
const textOf = (handed) => handed.pieces.map((p) => p.text).join('');

/**
 * What went out as the text that `is` accepts: { handed } with the steps in its pieces, or { others }: names of the ways
 * out that took something else made of readings, for telling why there is no answer.
 */
export function findSent(records, is) {
  const others = new Map();
  for (const thread of threadsOf(records)) {
    const { handed, odd } = follow(records, thread, { wanted: (h) => is(textOf(h)) });
    const those = handed.filter((h) => is(textOf(h)));
    // The same text goes through JSON.stringify's result, a Request and fetch; the one that sends says it best.
    const found = those.find((h) => WAYS_OUT.test(h.to)) ?? those.at(-1);
    if (found) return { handed: found, odd };
    for (const h of handed) others.set(h.to, (others.get(h.to) ?? 0) + 1);
  }
  return { others: [...others].map(([to, times]) => ({ to, times })) };
}

/** Each field of the text: { name, text, from: Map reading -> 'value' or 'choice', steps }. */
export function fieldsFrom({ pieces }) {
  let at = 0;
  const placed = pieces.map((p) => {
    const from = at;
    at += p.text.length;
    return { ...p, start: from, end: at };
  });
  const whole = pieces.map((p) => p.text).join('');
  return placesOfFields(whole).map(({ name, from, to }) => {
    const mine = placed.filter((p) => p.start < to && p.end > from);
    const sources = new Map();
    for (const p of mine)
      for (const [reading, how] of p.from) if (sources.get(reading) !== 'value') sources.set(reading, how);
    const steps = [...new Set(mine.flatMap((p) => p.steps ?? []))].sort((a, b) => a - b);
    return { name, text: whole.slice(from, to), from: sources, steps };
  });
}

/** The instructions of a lifted VM that ran in these steps of V8: Map run (from 1) -> Map address -> times. */
export function instructionsIn(lifted, steps) {
  const runs = new Map();
  const all = lifted.steps;
  for (const step of steps) {
    let [low, high] = [0, all.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (all[middle].at <= step) low = middle + 1;
      else high = middle;
    }
    const instruction = all[low - 1];
    if (!instruction || step > lifted.runs[instruction.run].until) continue;
    const run = instruction.run + 1;
    if (!runs.has(run)) runs.set(run, new Map());
    const addresses = runs.get(run);
    if (!addresses.has(instruction.pc)) addresses.set(instruction.pc, new Set());
    addresses.get(instruction.pc).add(low);
  }
  return new Map([...runs].map(([run, at]) => [run, new Map([...at].map(([pc, times]) => [pc, times.size]))]));
}
