// From the text a script sent to the readings in each of its fields, and to the instructions of the VM that made them.
//
// Three things that are known apart are put together here: which characters of the text came from which reading and in
// which steps of V8 (src/taint.js), which instruction of the VM ran in which step (src/lift.js), and where the fields
// are (src/deep-fields.js). core/src/taint/origins.rs adds which function put each one there, src/put-by.js where there
// is no core.
import { add, follow, followInCore, threadsOf } from './taint.js';
import { MOST, deepFields } from './deep-fields.js';
import { Nearest } from './nearest-text.js';
import { Buffer } from './platform.js';
import { chosenOf, isWayOut } from './equal-requests.js';
import { PutBy } from './put-by.js';

const NAMED = 60; // Fields that an error names
const textOf = (handed) => handed.pieces.map((p) => p.text).join('');
// Bytes that are no text have a letter for each byte.
const sentOf = (text, isBytes) => (isBytes ? Buffer.from(text, 'latin1') : text);

// What one thread handed out. Those that `is` accepts have `origins` and are in `found`, in order, with the constants
// that were sent.
function handedOut(records, thread, is, limits) {
  const asks = ({ to, text, isBytes, isConstant }) =>
    (!isConstant || isWayOut(to)) && is(sentOf(text, isBytes)) ? deepFields(text) : null;
  const said = followInCore(records, thread, { asks, limits });
  if (said) return said;
  const wanted = (h) => is(sentOf(textOf(h), h.isBytes));
  const watch = new PutBy(wanted);
  return { ...follow(records, thread, { wanted, watch, limits }), found: watch.found };
}

/**
 * What went out as the text or bytes that `is` accepts: { handed } with the steps in its pieces, a constant only when
 * no reading is in any of them. Or { others }: names of ways out that took something else made of readings, for telling
 * why there is no answer. `ended` says where it stopped, when the trace was too much to follow. With `sent`, `near` is
 * the text that is most like it. `which` is placeAmong() for a page that sent the same several times; `isUnsure`: it
 * could not be told which one this is.
 */
export function findSent(records, is, { limits, sent, which } = {}) {
  const others = new Map();
  const nearest = new Nearest(sent);
  let ended;
  for (const thread of threadsOf(records)) {
    const { handed, found, odd, ended: stop } = handedOut(records, thread, is, limits);
    const { chosen, isUnsure } = chosenOf(found, which);
    // The same text goes through JSON.stringify's result, a Request and fetch; the one that sends says it best.
    const made = handed.filter((h) => h.origins);
    const one = chosen ?? made.find((h) => isWayOut(h.to)) ?? made.at(-1) ?? found[0];
    ended ??= stop;
    if (one) return { handed: one, odd, ended, ...(isUnsure && { isUnsure }) };
    for (const h of handed) {
      others.set(h.to, (others.get(h.to) ?? 0) + 1);
      nearest.take(textOf(h), h.to);
    }
  }
  const near = nearest.found;
  return { others: [...others].map(([to, times]) => ({ to, times })), ...(near && { near }), ended };
}

/**
 * Each field of the text, also of what is encoded in it: { name, text, opened, from: Map reading -> how it went in, as
 * in src/taint.js, steps, put, reads }. followFrom() of src/core.js says what the last two are. `isCut` on the list:
 * there are more.
 */
export function fieldsFrom({ pieces, origins }) {
  let at = 0;
  const placed = pieces.map((p) => {
    const from = at;
    at += p.text.length;
    return { ...p, start: from, end: at };
  });
  const whole = pieces.map((p) => p.text).join('');
  const all = origins ?? deepFields(whole);
  const fields = all.map(({ name, text, opened, from, to, sources: own, put, reads }) => {
    const mine = placed.filter((p) => p.start < to && p.end > from);
    const sources = new Map();
    for (const p of mine) for (const [reading, how] of p.from) add(sources, reading, how);
    const steps = [...new Set(mine.flatMap((p) => p.steps ?? []))].sort((a, b) => a - b);
    return { name, text, opened, from: own ?? sources, steps, put, reads };
  });
  return Object.assign(fields, { isCut: all.isCut });
}
/** Why there is no field of this name, with those that are there. */
export function noField(name, fields) {
  const names = fields.slice(0, NAMED).map((f) => f.name);
  const more = fields.length > NAMED ? ` and ${fields.length - NAMED} more` : '';
  const missed = fields.isCut ? `. Only its first ${MOST} fields are looked at, and this can be a later one` : '';
  return `This request has no field ${name}; it has ${names.join(', ')}${more}${missed}`;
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
