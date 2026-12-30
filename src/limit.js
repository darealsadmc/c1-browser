// An end for whatever follows values through a trace. A page decides how long its trace is and what is in it, so no
// analysis may use as much memory as the page likes. How long a trace is does not count: only the memory that is really
// there does, and it is asked while the work runs. Everything that loops or fills lists for a page calls spend(); now
// and then that looks.
import { BOUND, collect, computed, free, installed, memory } from './platform.js';

const MEGABYTE = 1 << 20;
const KEPT = 2048; // Megabytes that always stay free for whoever sits at the computer
const SMALL = 256; // Megabytes. Work that took less is not what filled the computer, and ending it would free nothing
const LEAST = 1024; // Megabytes that a thread may have on a full computer. What it really takes is watched
const PART = 0.85; // Of what this process may use at all
const EVERY = 20_000; // What is spent between two looks
const LETTER = 8; // Bytes for one entry of a list
const WON = 0.8; // Of what was in use before. If less garbage is found, the next time would be soon

export class TooMuch extends Error {
  name = 'TooMuch';
}

let run = null; // What withLimit() was told, and { before, most, until, all }
let left = 0;

const inMegabytes = (bytes) => Math.round(bytes / MEGABYTE);

// Words for why `more` bytes have no room, or nothing. `part` of what is allowed.
function crowded(more, part) {
  const needs = memory().used + more;
  if (needs > run.before + (run.most - run.before) * part)
    return `it needs more than ${inMegabytes(run.most - (run.isGiven ? run.before : 0))} MB`;
  const isShort = needs - run.before > run.small * MEGABYTE && run.free() < run.kept * MEGABYTE;
  return isShort ? `${run.kept} MB of this computer's memory stay free` : undefined;
}
// What was used and what there was when it ended.
function counted() {
  const left = run.free();
  const there = Number.isFinite(left) ? `, ${inMegabytes(left)} of ${inMegabytes(installed())} MB are free` : '';
  return `it uses ${inMegabytes(memory().used)} MB${there}`;
}
function look(n) {
  if (!run) {
    left = EVERY;
    return;
  }
  run.spent += EVERY - left;
  left = EVERY;
  const more = n * LETTER;
  let why = crowded(more, 1);
  const about = why && counted(); // Before the garbage is gone
  if (why) {
    const { used } = memory();
    collect(); // Much of it can be used by nobody any more
    // What was collected is given back to the computer a moment later.
    if (memory().used + more < run.before + (used - run.before) * WON) why = undefined;
  }
  if (!why && computed() >= run.until) why = `it takes more than ${run.seconds} seconds of computing`;
  if (!why && run.spent > run.all) why = `it makes more than ${run.all / 1e6} million values`;
  if (why) throw new TooMuch(`Too much to follow, stopped at ${run.where()}: ${why} (${about ?? counted()})`);
}
/** Megabytes for a thread that is begun now: all that nobody uses, apart from what stays free. */
export const roomFor = () => Math.max(LEAST, inMegabytes(free()) - KEPT);

/** `n` is about how many entries or values are made now. Throws TooMuch, before they are made. */
export function spend(n = 1) {
  left -= n;
  if (left < 0) look(n);
}
/** A list with the same entry `length` times. */
export function filled(length, entry) {
  spend(length);
  return Array(length).fill(entry);
}

/**
 * Runs `work` with an end. `where` says in words how far it came. Inside of another one, that one counts.
 * `megabytes` are counted from what is in use now, `seconds` are those of computing, and `spent` is what is given to
 * spend(). Without them only the memory that is there counts, and in a page what BOUND says. `kept` megabytes stay
 * free on the computer as `free()` tells it, unless the work took less than `small`.
 */
export function withLimit(where, work, limits = {}) {
  if (run) return work();
  const { megabytes = Infinity, part = PART, seconds = Infinity, spent = Infinity, ...room } = { ...BOUND, ...limits };
  const isGiven = megabytes < Infinity;
  if (isGiven) collect(); // What is garbage already would count as room
  const { used, most } = memory();
  const allowed = Math.min(isGiven ? used + megabytes * MEGABYTE : Infinity, Math.max(used, most * part));
  run = { kept: KEPT, small: SMALL, free, ...room, where, seconds, isGiven, before: used, most: allowed };
  Object.assign(run, { until: computed() + seconds, spent: 0, all: spent });
  left = 0;
  try {
    return work();
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    throw new TooMuch(`Too much to follow, stopped at ${where()}: ${e.message}`, { cause: e });
  } finally {
    run = null;
  }
}
/** The same, and what `work` did until then stays. Gives words that say where it stopped, or nothing. */
export function untilLimit(where, work, limits) {
  try {
    withLimit(where, work, limits);
    return undefined;
  } catch (e) {
    if (!(e instanceof TooMuch)) throw e;
    return `${e.message}. Everything before that is answered, what came later is missing`;
  }
}
