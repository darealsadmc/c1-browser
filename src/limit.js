// An end for whatever follows values through a trace. A page decides how long its trace is and what is in it, so no
// analysis may use as much memory or time as the page likes. Everything that loops or fills lists for a page calls
// spend(); now and then that looks at the memory that is really in use.
import { collect, memory } from './platform.js';

const MEGABYTE = 1 << 20;
const MOST_MEGABYTES = 1200; // More than before the analysis began. 8 million steps took 400
const PART = 0.6; // Of what this process may use at all
const CROWDED = 0.2; // With so much in use, it is worth seeing what is garbage
const MOST_SECONDS = 600;
const EVERY = 20_000; // What is spent between two looks
const LETTER = 8; // Bytes for one entry of a list

export class TooMuch extends Error {
  name = 'TooMuch';
}

let run = null; // { most, until, where }
let left = 0;

function look(n) {
  left = EVERY;
  if (!run) return;
  const isOver = (part) => memory().used + n * LETTER > run.before + (run.most - run.before) * part;
  let isFull = isOver(1);
  if (isFull) {
    collect(); // Much of it can be used by nobody any more. If little is won, the next time would be soon
    isFull = isOver(0.8);
  }
  if (!isFull && performance.now() < run.until) return;
  const why = isFull ? `it needs more than ${Math.round((run.most - run.before) / MEGABYTE)} MB` : `it takes too long`;
  throw new TooMuch(`Too much to follow, stopped at ${run.where()}: ${why}. Trace fewer functions of this script`);
}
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

/** Runs `work` with an end. `where` says in words how far it came. Inside of another one, that one counts. */
export function withLimit(where, work, { megabytes = MOST_MEGABYTES, seconds = MOST_SECONDS } = {}) {
  if (run) return work();
  let { used, most } = memory();
  if (used > most * CROWDED) {
    collect();
    ({ used, most } = memory());
  }
  const room = Math.min(megabytes * MEGABYTE, Math.max(0, most * PART - used));
  run = { before: used, most: used + room, until: performance.now() + seconds * 1000, where };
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
