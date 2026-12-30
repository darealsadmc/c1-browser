// Which instructions of a VM went the same way, told from the index of a trace (src/step-check.js) without a formula.
// One way is worked out once, by the slow walk, and holds for all that went it (layer 2 of docs/SPEED.md).
//
// An instruction runs from one selection of the dispatcher to the next: the rest of the stretch that picked it, what
// that stretch called, and the beginning of the stretch that picks the next one. Two went the same way if
//
//   the same bytecodes ran, called from the same places
//   the same number picked them, or the same function: two opcodes can share a handler, or have two alike
//   the same reads and writes met at one place: whether two operands name the same register is no bytecode
//   the same lists were empty when something was taken from them
//   the same reads found what nobody had written yet, which came from outside
//
// Handlers that eval makes again and again are one if their bytecodes are the same.
import { contentOf as textOf } from './same-code.js';
import { codesOf, Ref, stepsOf } from './shadow.js';
import { NO_CALLER, StepCheck } from './step-check.js';

const BEGIN = 0; // Of the trie: nothing was seen yet
const [STRETCH, REST, MEETS, EMPTY, READ, WRITE, UNWRITTEN] = [0, 1, 2, 3, 4, 5, 6];

// Gives a number to each sequence of numbers. No two share one, however long they are.
class Sequences {
  #next = new Map(); // Number of a sequence and what comes behind it -> number of the longer one
  #parts = new Map();
  #count = 0;
  add(sequence, ...parts) {
    const key = parts.join();
    if (!this.#parts.has(key)) this.#parts.set(key, this.#parts.size);
    const step = sequence * 2 ** 26 + this.#parts.get(key);
    let next = this.#next.get(step);
    if (next === undefined) this.#next.set(step, (next = ++this.#count));
    return next;
  }
}

/**
 * { of, counts, check, picking, behind, calledBy, last, before, isUnwritten } of the instructions that a dispatcher
 * picks. `of`: for each time that one of its bytecodes ran, in the order of the trace, the number of the way that the
 * instruction behind it went. `counts`: how many went it. `picking`: the stretch that picked each instruction.
 * `behind(k)`: the place in the bytes right after that. `last`: the last instruction that ran while this one did, or
 * itself if it did not start the interpreter again. `before`: the one before it in the same run, or whatever ran
 * before. `isUnwritten(object, key)`: whether this place was read once before anybody wrote it.
 */
export function instructionWays(records, dispatch, bytes = stepsOf(records)) {
  const codes = codesOf(records);
  const sites = sitesOf(dispatch);
  const events = new Events();
  const picks = picksOf(codes, dispatch);
  const check = new StepCheck(records, bytes, events.eyes, { picks }).run().end();
  const { ways, way, caller, site } = check;
  const loops = new Set([...dispatch.heads].map((head) => Number(head.split(':')[0])));

  // ---- What a way is, whichever function it belongs to
  const contents = new Map();
  const contentOf = (code) => {
    const text = textOf(codes.get(code));
    if (!contents.has(text)) contents.set(text, contents.size);
    return contents.get(text);
  };
  const sequences = new Sequences();
  const pathOf = (code, offsets) => {
    const begin = sequences.add(BEGIN, 'code', contentOf(code));
    return offsets.reduce((all, offset) => sequences.add(all, offset), begin);
  };
  const about = ways.map(({ code, offsets }) => {
    const at = sites.filter(([number]) => number === code).map(([, offset]) => offsets.indexOf(offset));
    const picks = Math.min(...at.filter((n) => n >= 0));
    if (picks === Infinity) return { whole: pathOf(code, offsets), offsets };
    return { picks, before: pathOf(code, offsets.slice(0, picks)), after: pathOf(code, offsets.slice(picks)), offsets };
  });
  const rests = new Map(); // What a stretch did behind a call
  const restOf = (stretch, from) => {
    const key = `${way[stretch]} ${from}`;
    if (!rests.has(key)) {
      const { offsets } = about[way[stretch]];
      rests.set(key, pathOf(ways[way[stretch]].code, offsets.slice(offsets.indexOf(from) + 1)));
    }
    return rests.get(key);
  };

  // ---- The instructions
  const picking = [];
  for (let n = 0; n < check.stretches; n++) if (about[way[n]].picks !== undefined) picking.push(n);
  // Whether stretch `n` was called by `by`, or by something that it called, before it picked.
  const isBefore = (n, by) => {
    for (let x = n; caller[x] !== NO_CALLER && caller[x] >= by; x = caller[x])
      if (caller[x] === by) return about[way[by]].offsets.indexOf(site[x]) < about[way[by]].picks;
    return false;
  };
  const of = new Uint32Array(picking.length);
  for (const [k, from] of picking.entries()) {
    const to = picking[k + 1];
    const end = to ?? check.stretches;
    const parts = [from];
    let sequence = sequences.add(BEGIN, STRETCH, about[way[from]].after, events.pickedIn(from));
    // Those around it go on when it is over, up to the loop.
    for (let x = from; caller[x] !== NO_CALLER && !loops.has(ways[way[x]].code); x = caller[x])
      sequence = sequences.add(sequence, REST, restOf(caller[x], site[x]));
    const add = (n, by) => {
      parts.push(n);
      const up = caller[n] === NO_CALLER ? 'none' : caller[n] < from ? 'before' : caller[n] - by;
      sequence = sequences.add(sequence, STRETCH, about[way[n]].whole, up, site[n]);
    };
    for (let n = from + 1; n < end; n++) if (!isBefore(n, from)) add(n, from);
    if (to !== undefined) {
      sequence = sequences.add(sequence, STRETCH, about[way[to]].before);
      parts.push(to);
      for (let n = to + 1; n < check.stretches && isBefore(n, to); n++) add(n, to);
    }
    of[k] = events.meetings(sequences, sequence, parts);
  }
  const numbers = new Map();
  for (const [k, sequence] of of.entries()) {
    if (!numbers.has(sequence)) numbers.set(sequence, numbers.size);
    of[k] = numbers.get(sequence);
  }
  const counts = new Uint32Array(numbers.size);
  for (const number of of) counts[number]++;
  // Where the steps go on when instruction k was picked: behind what the dispatcher called to pick it.
  const behind = (k) => {
    let n = picking[k] + 1;
    while (n < check.stretches && isBefore(n, picking[k])) n++;
    return n < check.stretches ? check.position[n] : bytes.length;
  };
  // The function that instruction k called first: its handler, if handlers are functions.
  const calledBy = (k) => {
    const end = picking[k + 1] ?? check.stretches;
    for (let n = picking[k] + 1; n < end; n++) {
      if (caller[n] === picking[k] && !isBefore(n, picking[k])) return ways[way[n]].code;
    }
    return null;
  };
  // The instruction that started the run in which instruction k ran, or -1. Handlers that call each other are no runs.
  const parentOf = (k) => {
    if (!loops.size) return -1;
    for (let x = caller[picking[k]]; x !== NO_CALLER; x = caller[x]) {
      if (!loops.has(ways[way[x]].code)) continue;
      return lastUpTo(picking, caller[picking[k]]);
    }
    return -1;
  };
  const last = Int32Array.from(picking, (_, k) => k);
  const before = Int32Array.from(picking, (_, k) => k - 1);
  const newest = new Map(); // Instruction that started a run -> the last one of that run
  const parents = Int32Array.from(picking, (_, k) => parentOf(k));
  for (let k = picking.length - 1; k >= 0; k--)
    if (parents[k] >= 0) last[parents[k]] = Math.max(last[parents[k]], last[k]);
  for (const [k, parent] of parents.entries()) {
    const other = newest.get(parent);
    if (other !== undefined && last[other] === k - 1) before[k] = other;
    newest.set(parent, k);
  }
  const { isUnwritten } = events;
  return { of, counts, check, picking, behind, calledBy, last, before, isUnwritten };
}

const sitesOf = ({ places }) => [...places].map((place) => place.split(':').slice(1).map(Number));
/** Where a dispatcher has the numbers that it picks by: Map number of a function -> Set of the offsets in it. */
export function picksOf(codes, dispatch) {
  const picks = new Map();
  for (const [code, offset] of sitesOf(dispatch))
    picks.set(code, (picks.get(code) ?? new Set()).add(chosenAt(codes.get(code), offset)));
  return picks;
}

// The place of the last number in a rising list that is not above `most`, or -1.
function lastUpTo(list, most) {
  let [from, to] = [0, list.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (list[middle] <= most) from = middle + 1;
    else to = middle;
  }
  return from - 1;
}

// Where the numbers are that this bytecode picks by: a jump has only the answer of the comparison before it.
function chosenAt({ at }, offset) {
  if (!at.get(offset)?.name.startsWith('JumpIf')) return offset;
  for (const i of at.values()) if (i.next === offset && i.name.startsWith('Test')) return i.offset;
  return offset;
}

const nameOf = (v) => (v instanceof Ref ? `#${v.id}` : `${typeof v} ${String(v)}`);

const note = (all, object, key) => {
  if (!all.has(object)) all.set(object, new Set());
  all.get(object).add(key);
};

// The reads and writes of each stretch in their order: what the bytecodes do not say.
class Events {
  #first = [];
  #last = [];
  #objects = [];
  #keys = [];
  #kinds = [];
  #written = new Map(); // Object -> its keys that were written
  #unwritten = new Map(); // The same of those that were read before
  #picked = []; // By stretch, what it picked first
  #next = []; // The next one of the same stretch. Those of the functions it calls come in between
  eyes = {
    touch: (object, key, isWrite, f) => {
      if (!(object instanceof Ref)) return;
      const isNew = !isWrite && !this.#written.get(object.id)?.has(String(key));
      if (isNew || isWrite) note(isNew ? this.#unwritten : this.#written, object.id, String(key));
      this.#add(f.stretch, object.id, key, isWrite, isNew);
    },
    scope: (number, slot, isWrite, f) => this.#add(f.stretch, number, slot, isWrite),
    resized: (name, list, before, given, f) =>
      !before && !/^(reverse|sort)$/.test(name) && this.#add(f.stretch, list.id, name, null),
    pick: (values, f) => (this.#picked[f.stretch] ??= values.map(nameOf).join(' ')),
  };
  isUnwritten = (object, key) => !!this.#unwritten.get(object)?.has(String(key));
  pickedIn(stretch) {
    return this.#picked[stretch];
  }
  #add(stretch, object, key, isWrite, isNew) {
    if (stretch === NO_CALLER) return;
    const n = this.#objects.push(object) - 1;
    this.#keys.push(key);
    this.#kinds.push(isWrite === null ? EMPTY : isWrite ? WRITE : isNew ? UNWRITTEN : READ);
    this.#next.push(-1);
    if (this.#first[stretch] === undefined) this.#first[stretch] = n;
    else this.#next[this.#last[stretch]] = n;
    this.#last[stretch] = n;
  }
  // Goes on with a sequence: which events of these stretches are at a place that one of them writes.
  meetings(sequences, sequence, stretches) {
    const places = new Map(); // Object and key -> { events, isWritten }
    let n = 0;
    for (const stretch of stretches) {
      for (let e = this.#first[stretch] ?? -1; e >= 0; e = this.#next[e]) {
        n++;
        if (this.#kinds[e] === EMPTY) {
          sequence = sequences.add(sequence, EMPTY, n);
          continue;
        }
        if (this.#kinds[e] === UNWRITTEN) sequence = sequences.add(sequence, UNWRITTEN, n);
        const place = `${this.#objects[e]}.${String(this.#keys[e])}`;
        if (!places.has(place)) places.set(place, { events: [], isWritten: false });
        const all = places.get(place);
        all.events.push(n);
        all.isWritten ||= this.#kinds[e] === WRITE;
      }
    }
    for (const { events, isWritten } of places.values())
      if (isWritten && events.length > 1) sequence = sequences.add(sequence, MEETS, ...events);
    return sequence;
  }
}
