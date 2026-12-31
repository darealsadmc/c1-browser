// Finds places that look like the dispatcher of a VM by what they do, over a whole trace and without formulas.
//
// src/lift.js knows a dispatcher by where its opcode came from: a number that was read from a list. A VM that puts its
// opcodes together from single bits, or that gets its handlers out of a getter, hides that. What it cannot hide is that
// it runs a program. One place calls many functions, and some number tells which one comes next:
//
//   the same number always leads to the same function, also when the program comes back to it
//   more numbers than functions, because a program uses an instruction at more than one address
//   the number does not only count up: programs jump, and their instructions differ in length
//
// A list of listeners, or a callback that goes through a list, has one number for each function. Nothing here proves
// that a place is a dispatcher; it says where to look.
import { listBehind } from './site-program.js';
import { StepCheck } from './step-check.js';
import { begins, untilLimit } from './limit.js';
import { codesOf, Ref, stepsOf } from './shadow.js';

const FEWEST_CALLS = 30;
const FEWEST_TARGETS = 5;
const FEWEST_EACH = 3; // Calls of each function, on average
const MOST_COMMON = 0.6; // Of the calls of a place may go to one function
const MOST_SITES = 16; // Are watched a second time
const MOST_PLACES = 4000; // Numbers that are watched for one place
const TRIAL = 64; // Calls after which a number that seldom changes is no longer watched
const MOSTLY = 0.75; // Of the calls have a new number. An instruction can put a list of handlers in place that run next
const WRONG = 0.02; // Of the calls may contradict a number
const HISTORIES = [1, 2, 3, 6];
const SAMPLES = 40; // Calls of a place that are walked back
const EVERY = 2 ** 20; // Larger than any offset in a function

const siteOf = (f, offset) => f.program.code.number * EVERY + offset;
// What counts as one function. Handlers can be closures of the same code, `two((x, y) => x + y)`, and then each object
// is one. If the script makes its handlers anew for each run, only their code stays the same.
const NAMES = [(v) => v.id, (v) => `${v.what} ${v.about || v.id}`];

/** In how many calls the last `n` functions tell the next one, of those where the same `n` came more than once. */
export function knownFrom(sequence, n) {
  const after = new Map();
  for (let k = n; k < sequence.length; k++) {
    const key = sequence.slice(k - n, k).join();
    if (!after.has(key)) after.set(key, new Map());
    const next = after.get(key);
    next.set(sequence[k], (next.get(sequence[k]) ?? 0) + 1);
  }
  let [right, all] = [0, 0];
  for (const next of after.values()) {
    const sum = next.values().reduce((a, b) => a + b, 0);
    if (sum < 2) continue;
    all += sum;
    right += Math.max(...next.values());
  }
  return all ? right / all : null;
}

// Each place that calls something: how often, what, and how many functions in each run of its own. Once for each of
// NAMES.
function countCalls(records, bytes) {
  const sites = new Map();
  let runs = 0;
  const eyes = {
    enter(f) {
      f.run = ++runs;
    },
    call(target, given, hasReceiver, f, offset) {
      if (!(target instanceof Ref)) return;
      const key = siteOf(f, offset);
      if (!sites.has(key)) {
        const empty = (nameOf) => ({ key, nameOf, sequence: [], targets: new Map(), runs: new Map() });
        sites.set(key, NAMES.map(empty));
      }
      for (const { nameOf, sequence, targets, runs: own } of sites.get(key)) {
        const name = nameOf(target);
        if (!targets.has(name)) targets.set(name, { number: targets.size, count: 0 });
        const known = targets.get(name);
        known.count++;
        sequence.push(known.number);
        if (!own.has(f.run)) own.set(f.run, new Set());
        own.get(f.run).add(target);
      }
    },
  };
  new StepCheck(records, bytes, eyes).run().end();
  return [...sites.values()].flat();
}

// What one number has to say about the calls of a place.
class Teller {
  seen = 0;
  wrong = 0;
  again = 0; // Calls with a value that was there before
  values = new Map(); // Value -> function
  strides = new Set();
  #first = Infinity;
  #landings = new Set(); // Where it went on after it went back
  last = null;
  take(value, target) {
    this.seen++;
    if (this.values.has(value)) {
      this.again++;
      if (this.values.get(value) !== target) this.wrong++;
    } else this.values.set(value, target);
    if (this.last !== null) {
      this.strides.add(value - this.last);
      if (value < this.last) this.#landings.add(value);
    }
    this.#first = Math.min(this.#first, value);
    this.last = value;
  }
  // It went back to somewhere else than the beginning, or on in steps that differ, as no plain counter does.
  get jumps() {
    const forward = [...this.strides].filter((n) => n > 0).length;
    return forward > 1 || [...this.#landings].some((value) => value !== this.#first);
  }
}

// A VM that is set up anew for each run has other functions each time. Those of one code are told apart by when they
// were made after the first that ran. If a run made them in another way, one handler gets two names, and each has to be
// explained on its own.
function handlerNames(runs) {
  const names = new Map();
  for (const all of runs.values())
    for (const own of Map.groupBy(all, NAMES[1]).values()) {
      const first = Math.min(...own.map((f) => f.id));
      for (const f of own) if (!names.has(f.id)) names.set(f.id, `${NAMES[1](f)} ${f.id - first}`);
    }
  return names;
}

// Watches the numbers that change between two calls of each place.
class Watch {
  #sites; // Place in the code -> what is counted there, once for each of NAMES
  #written = new Map(); // Place -> its number
  #log = []; // The last places that were written, in their order
  #dropped = 0; // Places that were written before those
  constructor(sites) {
    const watched = sites.map((site) => {
      const all = site.sequence.length;
      const count = Math.min(SAMPLES, all);
      const wanted = new Set(Array.from({ length: count }, (_, k) => Math.floor((k * all) / count) + 1));
      return { ...site, calls: 0, from: 0, tellers: new Map(), wanted, samples: [] };
    });
    this.#sites = Map.groupBy(watched, (site) => site.key);
  }
  wrote(place, value) {
    if (typeof value !== 'number') return;
    this.#written.set(place, value);
    this.#log.push(place);
    if (this.#log.length < MOST_PLACES * 2) return;
    this.#log = this.#log.slice(-MOST_PLACES);
    this.#dropped += MOST_PLACES;
  }
  // `at`: where the walk back to what chose the function has to begin and end.
  called(target, f, offset, at) {
    const sites = this.#sites.get(siteOf(f, offset));
    if (!sites || !(target instanceof Ref)) return false;
    for (const site of sites) this.#calledAt(site, target, f, at);
    return true;
  }
  #calledAt(site, target, f, at) {
    const { number } = site.targets.get(site.nameOf(target));
    site.calls++;
    const changed = new Set(this.#log.slice(Math.max(site.from - this.#dropped, 0)));
    site.from = this.#dropped + this.#log.length;
    for (const place of changed) this.#tell(site, place, this.#written.get(place), number);
    f.R.forEach((v, slot) => {
      if (typeof v === 'number') this.#tell(site, `register ${f.program.names[slot]}`, v, number);
    });
    if (site.wanted.has(site.calls))
      site.samples.push({ ...at, target, values: new Map([...site.tellers].map(([place, t]) => [place, t.last])) });
    if (site.calls % TRIAL) return;
    for (const [place, { seen, wrong }] of site.tellers)
      if (seen < site.calls / 2 || wrong > seen / 4) site.tellers.delete(place);
  }
  #tell(site, place, value, number) {
    const { tellers } = site;
    if (!tellers.has(place)) {
      if (tellers.size >= MOST_PLACES) return;
      tellers.set(place, new Teller());
    }
    tellers.get(place).take(value, number);
  }
  // The number that tells best what a place calls, or null.
  positionOf({ key, nameOf, targets, runs }) {
    // Functions with one code can be different handlers, as those of a maker are. In one run they are told apart.
    const handlers = runs.values().reduce((most, all) => Math.max(most, all.size), targets.size);
    const { tellers, calls, samples } = this.#sites.get(key).find((site) => site.nameOf === nameOf);
    const good = [...tellers]
      .filter(([, t]) => t.seen >= calls * MOSTLY && t.wrong <= t.seen * WRONG && t.again > 0)
      .filter(([, t]) => t.values.size > handlers && t.jumps)
      .sort(([, a], [, b]) => a.wrong - b.wrong || b.seen - a.seen || a.values.size - b.values.size);
    if (!good.length) return null;
    const [[place, { values, seen, wrong, again }]] = good;
    return { place, addresses: values.size, seen, wrong, again, rivals: good.length - 1, samples };
  }
}

/**
 * The places of a recorded trace that call many functions, the most used first: [{ code, script, start, offset, calls,
 * targets, common, runs, known, position,
 * program }]. `common` is the share of the most common function, `known` how well the
 * last 1, 2, 3 and 6 functions tell the next one. `position` is the number that tells which function is called,
 * { place, addresses, seen, wrong, again, rivals }, or null. Only a place with a `position` looks like a dispatcher.
 * `program` is the list which the choice was read from at that position, see src/site-program.js, or null.
 */
export function callSites(records, bytes = stepsOf(records)) {
  if (!bytes) return [];
  const isMany = ({ sequence, targets }) =>
    sequence.length >= FEWEST_CALLS &&
    targets.size >= FEWEST_TARGETS &&
    sequence.length >= targets.size * FEWEST_EACH &&
    Math.max(...targets.values().map((t) => t.count)) <= sequence.length * MOST_COMMON;
  const places = [...Map.groupBy(countCalls(records, bytes).filter(isMany), (site) => site.key).values()]
    // Both ways to count give the same if no code has more than one closure.
    .map(([one, other]) => (other && other.targets.size < one.targets.size ? [one, other] : [one]))
    .sort(([a], [b]) => b.sequence.length - a.sequence.length)
    .slice(0, MOST_SITES);
  const sites = places.flat();
  if (!sites.length) return [];
  const watch = new Watch(sites);
  const eyes = {
    open(stretch, f) {
      f.near = { stretch, begun: check.steps, passed: 0 };
      f.first ??= f.near;
    },
    call(target, given, hasReceiver, f, offset) {
      const at = {
        code: f.program.code.number,
        offset,
        near: f.near,
        wide: f.behind?.get(offset) ?? f.first,
        now: check.steps,
      };
      if (watch.called(target, f, offset, at)) (f.behind ??= new Map()).set(offset, { ...f.near, passed: 1 });
    },
    touch(object, key, isWrite, f) {
      if (!isWrite || !(object instanceof Ref) || (typeof key !== 'string' && typeof key !== 'number')) return;
      watch.wrote(`${object.id}.${key}`, f.acc);
      // Each call of a VM's function can have a memory of its own.
      watch.wrote(`any ${object.what}.${key}`, f.acc);
    },
    scope: (number, slot, isWrite, f) => isWrite && watch.wrote(`scope ${number}.${slot}`, f.acc),
  };
  const check = new StepCheck(records, bytes, eyes);
  check.run().end();
  const codes = codesOf(records);
  return places.map((ways) => {
    const positions = ways.map((site) => watch.positionOf(site));
    const best = Math.max(0, positions.findIndex(Boolean));
    const { key, nameOf, sequence, targets, runs } = ways[best];
    const { samples, ...position } = positions[best] ?? {};
    const { number, script, start } = codes.get(Math.floor(key / EVERY));
    return {
      code: number,
      script,
      start,
      offset: key % EVERY,
      calls: sequence.length,
      targets: targets.size,
      handlers: nameOf === NAMES[1] ? handlerNames(runs) : null,
      common: Math.max(...targets.values().map((t) => t.count)) / sequence.length,
      runs: runs.size,
      known: Object.fromEntries(HISTORIES.map((n) => [n, knownFrom(sequence, n)])),
      position: samples ? position : null,
      program: samples ? listBehind(samples, position.place, { records, bytes, check }) : null,
    };
  });
}

// The name of a field is a text of the page.
const placeText = (place) =>
  /^(register \w+|(any \w+|scope \d+|\d+)\.\d+)$/.test(place) ? place : 'a field with a name';

/** The same for a person: what looks like a dispatcher, with the numbers that say so, or an empty text. */
export function callSitesText(sites) {
  const percent = (x) => (x === null ? '?' : `${Math.round(x * 100)}%`);
  const texts = sites.flatMap(({ position, calls, targets, common, known, runs, program, ...at }) => {
    if (!position) return [];
    const { place, addresses, again, wrong } = position;
    return [
      `the call at bytecode ${at.offset} of the function ${at.script}:${at.start}`,
      `${calls} calls of ${targets} functions in ${runs} runs, the most common one ${percent(common)}`,
      `the next one is known from the last 1, 2, 3 and 6 in ${Object.values(known).map(percent).join(', ')}`,
      `${placeText(place)} tells which one is called with ${addresses} values`,
      `${again} calls came back to a value and ${wrong} of them called something else`,
      program
        ? `in ${program.fits} of ${program.tried} calls that were followed back the choice was read from the list ${program.list} at that number${program.unit > 1 ? ` divided by ${program.unit}` : ''}, between ${program.first} and ${program.last}`
        : 'no list was found that the choice is read from',
    ].join(', ');
  });
  if (sites.ended) return sites.ended;
  return texts.length ? `Looks like a dispatcher by what it does, not proven: ${texts.join('. ')}` : '';
}

const placesOf = new WeakMap(); // Records -> their places
/** The same, kept: it reads the trace twice more, so it is asked only when the formulas do not settle it. */
export function doingLikeOne(records) {
  if (placesOf.has(records)) return placesOf.get(records);
  let places = [];
  begins('calls of many functions');
  const ended = untilLimit(
    () => 'the search for calls of many functions',
    () => (places = callSites(records)),
  );
  placesOf.set(records, Object.assign(places, { ended }));
  return places;
}

// Where lift() finds the position: { register } of the function that calls, or { key, object } or { key, what } for the
// object with that number, or for the one of that kind that got such an entry last.
function whereIs(place) {
  const [, register] = /^register (\w+)$/.exec(place) ?? [];
  if (register) return { register };
  const [, what, object, name] = /^(?:any (\w+)|(\d+))\.(.+)$/s.exec(place) ?? [];
  if (name === undefined) return null; // A variable of a scope
  const key = /^\d+$/.test(name) ? Number(name) : name;
  return what ? { what, key } : { object: Number(object), key };
}

/** What lift() needs to cut a trace at such a place, or null if its position or its program is not known. */
export function dispatchFrom({ code, offset, calls, targets, handlers, position, program }, records) {
  const where = position && whereIs(position.place);
  if (!where || !program) return null;
  const loops = [...codesOf(records).get(code).at.values()].filter((i) => i.name === 'JumpLoop' && i.offset > offset);
  const heads = loops.map((i) => i.operands.at(-1)).filter((head) => head <= offset);
  const site = `calls:${code}:${offset}`;
  return {
    kind: 'calls',
    site,
    places: new Set([site]),
    code,
    offset,
    handlers, // Number of a function -> its name, if each run has functions of its own
    count: calls,
    opcodes: new Set(Array.from({ length: targets }, (_, n) => n)),
    heads: new Set(heads.map((head) => `${code}:${head}`)),
    position: where,
    program: Number(program.list.slice(1)),
    path: '',
    plain: true,
    others: [],
  };
}
