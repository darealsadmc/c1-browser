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
const BEHIND = 256; // Megabytes more for what is done with values that took all that was allowed
const STEP = 0.05; // Of what is allowed, between two times that isFuller() collects garbage
const WON = 0.8; // Of what was in use before. If less garbage is found, the next time would be soon

export class TooMuch extends Error {
  name = 'TooMuch';
}

// Whoever waits: `tell({ stage, at, part, used, left })` hears a few times a second how far it is, `part` from 0 to 1,
// and `stops()` counts how often they asked for an end. `often`: milliseconds between two, for the tests.
let watcher = null;
let stage = '';
let told = 0;
const heeded = new WeakMap(); // Whoever waits -> how many of those stops have ended something
const OFTEN = 250;
// `who()`: an object for whoever waits now, if there are several.
export function watched(by) {
  watcher = by && { ...by };
}
/** What is done from now on, in a few words for whoever waits. Gives what was done until now. */
export function begins(name) {
  const before = stage;
  stage = name;
  told = 0;
  return before;
}
/**
 * Waits for `work(signal)`, which runs in another program and tells nothing by itself: whoever waits hears that it goes
 * on. `signal` is aborted when they ask for an end.
 */
export async function during(name, work) {
  if (!watcher) return work();
  const before = begins(name);
  const end = new AbortController();
  const timer = setInterval(() => {
    watcher.tell({ stage: name, at: '', used: memory().used, left: free() });
    if (isAsked()) end.abort();
  }, watcher.often ?? OFTEN);
  try {
    return await work(end.signal);
  } finally {
    clearInterval(timer);
    begins(before);
  }
}
/** Whether somebody asked for an end. What is known already is still worked out, but nothing new is begun. */
export const wasStopped = () => (watcher?.stops?.() ?? 0) > 0;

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
function counted({ used, left } = { used: memory().used, left: run.free() }) {
  const there = Number.isFinite(left) ? `, ${inMegabytes(left)} of ${inMegabytes(installed())} MB are free` : '';
  return `it uses ${inMegabytes(used)} MB${there}`;
}
/** Whether this is why something ended, and not a lack of memory. */
export const saysStopped = (words) => /^Stopped at /.test(words ?? '');
const textOf = (at) => at.text ?? at;
function tell(at, room) {
  const now = performance.now();
  if (now - told < (watcher.often ?? OFTEN)) return;
  told = now;
  watcher.tell({ stage, at: textOf(at), part: at.part, ...room() });
}
// Whether whoever waits asked for an end that nothing heeded yet.
function isAsked() {
  const who = watcher?.who?.() ?? watcher;
  if (!who || watcher.stops() <= (heeded.get(who) ?? 0)) return false;
  heeded.set(who, watcher.stops());
  return true;
}
function look(n) {
  if (!run) {
    left = EVERY;
    return;
  }
  if (watcher) tell(run.where(), () => ({ used: memory().used, left: run.free() }));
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
  if (isAsked()) throw new TooMuch(`Stopped at ${textOf(run.where())} (${counted()})`);
  if (why) throw new TooMuch(`Too much to follow, stopped at ${textOf(run.where())}: ${why} (${about ?? counted()})`);
}
/**
 * Whether more than `part` of the memory for this work is taken, by what is still needed. For work that can go on with
 * keeping less. Collecting garbage takes long, so after a no it is asked again only when some more is in use.
 */
export function isFuller(part) {
  if (!run || memory().used < run.asked || !crowded(0, part)) return false;
  collect();
  const { used } = memory();
  run.asked = used + (run.most - run.before) * STEP;
  return !!crowded(0, part);
}
/** Megabytes for a thread that is begun now: all that nobody uses, apart from what stays free. */
export const roomFor = () => Math.max(LEAST, inMegabytes(free()) - KEPT);

/** The same for a thread that goes on for hours: what is free will be another number then, and it is asked again. */
export const roomEver = () => Math.max(LEAST, inMegabytes(installed()) - KEPT);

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

// The inner one knows better how far it is.
function inside(where, work) {
  const outer = run.where;
  run.where = where;
  try {
    return work();
  } finally {
    run.where = outer;
  }
}
/**
 * Runs `work` with an end. `where` says in words how far it came, or gives { text, part } with `part` from 0 to 1.
 * Inside of another one, that one counts.
 * `megabytes` are counted from what is in use now, `seconds` are those of computing, and `spent` is what is given to
 * spend(). Without them only the memory that is there counts, and in a page what BOUND says. `kept` megabytes stay
 * free on the computer as `free()` tells it, unless the work took less than `small`.
 */
export function withLimit(where, work, limits = {}) {
  if (run) return inside(where, work);
  const { megabytes = Infinity, part = PART, seconds = Infinity, spent = Infinity, ...room } = { ...BOUND, ...limits };
  const isGiven = megabytes < Infinity;
  if (isGiven) collect(); // What is garbage already would count as room
  const { used, most } = memory();
  const allowed = Math.min(isGiven ? used + megabytes * MEGABYTE : Infinity, Math.max(used, most * part));
  run = { kept: KEPT, small: SMALL, free, ...room, where, seconds, isGiven, before: used, most: allowed };
  Object.assign(run, { until: computed() + seconds, spent: 0, all: spent, asked: 0 });
  left = 0;
  try {
    return work();
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    throw new TooMuch(`Too much to follow, stopped at ${textOf(where())}: ${e.message}`, { cause: e });
  } finally {
    run = null;
  }
}
/** What is said behind the words for an end that kept what was found until then. */
export const REST = 'Everything before that is answered, what came later is missing';
/**
 * The same for `work(goesOn)` whose values are not in the memory of this thread, as those of WASM. It asks
 * `goesOn(where, bytes)` now and then, `where` as above and `bytes` what it holds, and has to end by itself after a no.
 * Gives words that say where it was told to, or nothing. Behind `goesOn` it is told how many bytes it may hold, and
 * then comes what gives these words while it still runs. `goesOn.behind(where, bytes)` is for what it does with the
 * values afterwards. They can have taken all that there was, so that has room of its own, and an end throws TooMuch.
 */
export function outside(work) {
  const rest = run?.isGiven ? inMegabytes(run.most - memory().used) : Infinity;
  const most = Math.min(rest, memory().given ?? Infinity, BOUND.megabytes ?? Infinity, roomFor());
  let ended;
  const goesOn = (where, bytes) => {
    const room = () => ({ used: memory().used + bytes, left: free() });
    if (watcher) tell(where, room);
    const words = `topped at ${textOf(where)}`;
    if (isAsked()) ended = `S${words} (${counted(room())})`;
    else if (bytes > most * MEGABYTE)
      ended = `Too much to follow, s${words}: it needs more than ${most} MB (${counted(room())})`;
    else if (run && computed() >= run.until)
      ended = `Too much to follow, s${words}: it takes more than ${run.seconds} seconds of computing (${counted(room())})`;
    else if (bytes > SMALL * MEGABYTE && free() < KEPT * MEGABYTE)
      ended = `Too much to follow, s${words}: ${KEPT} MB of this computer's memory stay free (${counted(room())})`;
    else return true;
    return false;
  };
  let before; // What was held when that began
  goesOn.behind = (where, bytes) => {
    before ??= bytes;
    const room = () => ({ used: memory().used + bytes, left: free() });
    if (watcher) tell(where, room);
    if (isAsked()) throw new TooMuch(`Stopped at ${where} (${counted(room())})`);
    if (bytes <= before + BEHIND * MEGABYTE) return true;
    const why = `it needs more than ${BEHIND} MB of its own`;
    throw new TooMuch(`Too much to follow, stopped at ${where}: ${why} (${counted(room())})`);
  };
  work(goesOn, most * MEGABYTE, () => ended);
  return ended;
}
/** The same as withLimit(), and what `work` did until then stays. Gives words that say where it stopped, or nothing. */
export function untilLimit(where, work, limits) {
  try {
    withLimit(where, work, limits);
    return undefined;
  } catch (e) {
    if (!(e instanceof TooMuch)) throw e;
    return `${e.message}. ${REST}`;
  }
}
