// What a VM held at every step of its runs. Not one object for each step: every write stands once in packed arrays, in
// the order it happened, and once more sorted by place, so what a place held at any step is found by halving.
//
// A place is a cell of an object, `17.3`, a variable that functions share, `c4.2` (scope 4, slot 2), or a register of
// a function of the interpreter in one run, `0:f3.r4`. What was seen at a place before anything wrote there counts as
// there from the beginning.
import { OTHER, Ref } from './shadow.js';

/** What a place holds when something changed it and nobody saw to what. */
export const LOST = Symbol('not known until it is read again');

class Column {
  length = 0;
  constructor(Type, size = 1024) {
    this.all = new Type(size);
  }
  push(v) {
    if (this.length === this.all.length) {
      const more = new this.all.constructor(this.length * 2);
      more.set(this.all);
      this.all = more;
    }
    this.all[this.length++] = v;
  }
  get bytes() {
    return this.all.byteLength;
  }
  fit() {
    this.all = this.all.slice(0, this.length);
  }
}

// Values: what kind each is, and a number that says the rest.
const PLAIN = [undefined, null, false, true, OTHER, LOST];
const [NUMBER, TEXT, REF] = [6, 7, 8];
class Values {
  kinds = new Column(Uint8Array);
  numbers = new Column(Float64Array);
  constructor(texts, refs) {
    Object.assign(this, { texts, refs });
  }
  push(v) {
    if (typeof v === 'number') {
      this.kinds.push(NUMBER);
      this.numbers.push(v);
    } else if (typeof v === 'string' || v instanceof Ref) {
      const table = typeof v === 'string' ? this.texts : this.refs;
      if (!table.numbers.has(v)) {
        table.numbers.set(v, table.list.length);
        table.list.push(v);
      }
      this.kinds.push(typeof v === 'string' ? TEXT : REF);
      this.numbers.push(table.numbers.get(v));
    } else {
      this.kinds.push(PLAIN.includes(v) ? PLAIN.indexOf(v) : PLAIN.indexOf(OTHER));
      this.numbers.push(0);
    }
  }
  at(n) {
    const [kind, number] = [this.kinds.all[n], this.numbers.all[n]];
    if (kind === NUMBER) return number;
    return kind === TEXT ? this.texts.list[number] : kind === REF ? this.refs.list[number] : PLAIN[kind];
  }
}

// How a write came about: by the step that was going on, by an earlier one that stood still meanwhile, or by something
// outside of the VM, which only shows when a step reads another value than the one that was left there. From BUILT_IN
// on it is a built-in function that a step called: its number in a list.
const [OWN, EARLIER, OUTSIDE, BUILT_IN] = [0, 1, 2, 3];
/** So many entries are written one by one when a list gets shorter. */
export const MOST_GONE = 1000;
const MOST_CALLS = 255 - BUILT_IN; // Places that call such a function and are told apart

export class States {
  #ids = new Map();
  places = []; // { key, name, run, first: index of its first known value or -1, seen: the step that found it }
  #now = []; // Place -> index of the last write, or -1
  #texts = { list: [], numbers: new Map() };
  #refs = { list: [], numbers: new Map() };
  #addresses = new Column(Float64Array);
  #kinds = new Column(Uint32Array);
  #runs = new Column(Uint32Array);
  #at = new Column(Float64Array); // V8 steps
  #from = new Column(Uint32Array); // Where the writes of a step begin
  #targets = new Column(Uint32Array);
  #how = new Column(Uint8Array);
  #values = new Values(this.#texts, this.#refs);
  #first = new Values(this.#texts, this.#refs);
  #owners = new Map(); // Write -> step, for those of EARLIER
  #opcodes = { list: [], numbers: new Map() };
  #cells = new Map(); // Object -> the places in it
  #calls = { list: [], numbers: new Map() }; // { name, code }: a built-in function and the one that calls it
  #losses = new Map(); // Object -> [{ index, step, by }]: all of it was lost before that write
  #next = null; // Step -> the one after it in the same run, or -1
  #sorted = null;
  #sortedByAddress = null;

  // ---- While the recording is read
  begin({ pc, kind, run, at }) {
    this.#addresses.push(typeof pc === 'number' ? pc : Number.NaN);
    this.#kinds.push(this.#opcode(kind));
    this.#runs.push(run);
    this.#at.push(at);
    this.#from.push(this.#targets.length);
    return this.length - 1;
  }
  #opcode(kind) {
    const { list, numbers } = this.#opcodes;
    if (!numbers.has(kind)) {
      numbers.set(kind, list.length);
      list.push(kind);
    }
    return numbers.get(kind);
  }
  #place(key, name, run) {
    let id = this.#ids.get(key);
    if (id !== undefined) return id;
    id = this.places.length;
    this.#ids.set(key, id);
    const dot = key.lastIndexOf('.');
    const holder = /^\d+\./.test(key) ? Number(key.slice(0, key.indexOf('.'))) : key.slice(0, dot);
    this.places.push({ key, name, run, holder, first: -1 });
    this.#now.push(-1);
    if (!this.#cells.has(holder)) this.#cells.set(holder, []);
    this.#cells.get(holder).push(id);
    return id;
  }
  // What a step found somewhere.
  read(key, name, run, v) {
    const id = this.#place(key, name, run);
    const last = this.#now[id];
    const place = this.places[id];
    const isLost = this.#losses.size > 0 && this.#lossOf(place, last) !== undefined;
    if (last < 0 && place.first < 0 && !isLost) {
      place.first = this.#first.kinds.length;
      place.seen = this.length - 1;
      this.#first.push(v);
    } else if (isLost || !Object.is(last < 0 ? this.#first.at(place.first) : this.#values.at(last), v))
      this.#write(id, v, OUTSIDE);
  }
  // `step`: whose write it is.
  write(key, name, run, v, step) {
    this.#write(this.#place(key, name, run), v, step === this.length - 1 ? OWN : EARLIER, step);
  }
  // A list was `from` entries long at its shortest, and `to` before: what lay between is gone, also what nobody has read
  // so far. `isWritten` tells which places got a value again in the same step.
  shorten(holder, { from, to }, run, step, isWritten = () => false) {
    if (to - from > MOST_GONE) return void this.lose(holder, step, { name: 'length' });
    for (let n = from; n < to; n++) {
      const key = `${holder}.${n}`;
      if (!isWritten(key, n)) this.write(key, key, run, undefined, step);
    }
  }
  // The same for what a built-in function wrote. `by`: { name, code }, its name and the function that called it.
  change(key, v, step, by) {
    this.#write(this.#place(key, key, this.#runs.all[step]), v, BUILT_IN + this.#call(by), step);
  }
  // Nobody knows what is in an object from now on.
  lose(holder, step, by) {
    if (!this.#losses.has(holder)) this.#losses.set(holder, []);
    this.#losses.get(holder).push({ index: this.#targets.length, step, by });
  }
  #call(by) {
    const { list, numbers } = this.#calls;
    const key = `${by.code?.number} ${by.name}`;
    if (!numbers.has(key)) numbers.set(key, list.length < MOST_CALLS ? list.push(by) - 1 : MOST_CALLS - 1);
    return numbers.get(key);
  }
  // The last time that nobody knew what was in a place, behind a write to it and before a step.
  #lossOf({ holder }, write, n = Infinity) {
    const all = this.#losses.get(holder);
    if (!all) return undefined;
    let [low, high] = [0, all.length];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (all[middle].step < n) low = middle + 1;
      else high = middle;
    }
    return low > 0 && all[low - 1].index > write ? all[low - 1] : undefined;
  }
  #write(id, v, how, step) {
    const index = this.#targets.length;
    this.#targets.push(id);
    this.#how.push(how);
    this.#values.push(v);
    this.#now[id] = index;
    if (how === EARLIER || (how >= BUILT_IN && step !== this.length - 1)) this.#owners.set(index, step);
  }
  // Which opcode it is shows only once its handler was picked.
  isKind(step, kind) {
    this.#kinds.all[step] = this.#opcode(kind);
  }
  done() {
    this.#now = null;
    this.#from.push(this.#targets.length);
    for (const c of [this.#addresses, this.#kinds, this.#runs, this.#at, this.#from, this.#targets, this.#how]) c.fit();
    for (const v of [this.#values, this.#first]) for (const c of [v.kinds, v.numbers]) c.fit();
    this.#sorted = byKey(this.#targets.all, this.places.length);
    this.#next = new Int32Array(this.length).fill(-1);
    const later = new Map();
    for (let n = this.length - 1; n >= 0; n--) {
      const run = this.#runs.all[n];
      this.#next[n] = later.get(run) ?? -1;
      later.set(run, n);
    }
    return this;
  }

  // ---- Afterwards
  get length() {
    return this.#addresses.length;
  }
  get writes() {
    return this.#targets.length;
  }
  get bytes() {
    const columns = [this.#addresses, this.#kinds, this.#runs, this.#at, this.#from, this.#targets, this.#how];
    const values = [this.#values, this.#first].flatMap((v) => [v.kinds, v.numbers]);
    const sorted = [this.#sorted, this.#sortedByAddress].filter(Boolean).flatMap((s) => [s.starts, s.order]);
    if (this.#next) sorted.push(this.#next);
    return [...columns, ...values].reduce((n, c) => n + c.bytes, 0) + sorted.reduce((n, a) => n + a.byteLength, 0);
  }
  #check(n) {
    if (!Number.isInteger(n) || n < 0 || n >= this.length) throw new Error(`There are steps 0 to ${this.length - 1}`);
  }
  step(n) {
    this.#check(n);
    return {
      n,
      pc: this.#addresses.all[n],
      kind: this.#opcodes.list[this.#kinds.all[n]],
      run: this.#runs.all[n],
      at: this.#at.all[n],
    };
  }
  // The step after this one in the same run, or -1.
  next(n) {
    return this.#next[n];
  }
  id(key) {
    return this.#ids.get(key);
  }
  cellsOf(holder) {
    return this.#cells.get(holder) ?? [];
  }
  // The first write that a step did itself. What it found changed when it began was so before it.
  #beginOf(n) {
    let at = this.#from.all[n];
    const end = this.#from.all[n + 1];
    while (at < end && this.#how.all[at] === OUTSIDE) at++;
    return at;
  }
  // The last write to a place before one index, or -1.
  #last(id, before) {
    const { starts, order } = this.#sorted;
    let [low, high] = [starts[id], starts[id + 1]];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (order[middle] < before) low = middle + 1;
      else high = middle;
    }
    return low > starts[id] ? order[low - 1] : -1;
  }
  #valueOf(id, write, n) {
    const place = this.places[id];
    const { first } = place;
    if (n !== undefined && this.#lossOf(place, write, n)) return null;
    if (write >= 0) {
      const v = this.#values.at(write);
      return v === LOST ? null : { v };
    }
    return first >= 0 ? { v: this.#first.at(first) } : null;
  }
  // { v } of a place when a step began, or null if nothing is known of it by then.
  value(id, n) {
    return this.#valueOf(id, this.#last(id, this.#beginOf(n)), n);
  }
  /** { v } of a place after the last step, or null. */
  end(id) {
    return this.#valueOf(id, this.#last(id, this.#targets.length), Infinity);
  }
  // Who gave a place the value it has when a step begins: { step, how }, or null if it was there from the beginning.
  // `how` is own, outside or built-in. That has `by`, and `v` is LOST if nobody knows what it wrote.
  writer(id, n) {
    const index = this.#last(id, this.#beginOf(n));
    const loss = this.#lossOf(this.places[id], index, n);
    if (loss) return { id, v: LOST, step: loss.step, how: 'built-in', by: loss.by };
    return index < 0 ? null : this.#writeAt(index);
  }
  #writeAt(index) {
    const how = this.#how.all[index];
    const step = this.#owners.get(index) ?? this.#stepOf(index);
    return {
      index,
      id: this.#targets.all[index],
      v: this.#values.at(index),
      step,
      how: ['own', 'own', 'outside'][how] ?? 'built-in',
      ...(how >= BUILT_IN && { by: this.#calls.list[how - BUILT_IN] }),
    };
  }
  #stepOf(index) {
    let [low, high] = [0, this.length];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.#from.all[middle] <= index) low = middle + 1;
      else high = middle;
    }
    return low - 1;
  }
  // The step that gives a place its next value, from one step on, or -1.
  nextWrite(id, n) {
    return this.following(id, n)?.step ?? -1;
  }
  /** The next write to a place whose value is known, from one step on, as history() gives it, or undefined. */
  following(id, n) {
    const { starts, order } = this.#sorted;
    const last = this.#last(id, this.#beginOf(n));
    let at = last < 0 ? starts[id] : starts[id] + rank(order, starts[id], starts[id + 1], last) + 1;
    while (at < starts[id + 1] && this.#values.at(order[at]) === LOST) at++;
    return at < starts[id + 1] ? this.#writeAt(order[at]) : undefined;
  }
  // Every write to a place that is known: { step, v, how }.
  *history(id) {
    const { starts, order } = this.#sorted;
    for (let k = starts[id]; k < starts[id + 1]; k++) {
      const write = this.#writeAt(order[k]);
      if (write.v !== LOST) yield write;
    }
  }
  // What was there before anything wrote it, as far as it was seen.
  beginning(id) {
    return this.#valueOf(id, -1)?.v;
  }
  timesWritten(id) {
    return this.#sorted.starts[id + 1] - this.#sorted.starts[id];
  }
  // The places that got a value from the beginning of one step to the beginning of a later one.
  written(from, to) {
    const [a, b] = [this.#beginOf(from), to >= this.length ? this.#targets.length : this.#beginOf(to)];
    const all = new Set(this.#targets.all.subarray(a, b));
    for (const [holder, losses] of this.#losses)
      if (losses.some(({ step }) => step >= from && step < to)) for (const id of this.cellsOf(holder)) all.add(id);
    return all;
  }
  // What a step wrote itself: [{ id, v }], the last value of each place.
  ownWrites(n) {
    const out = new Map();
    const [a, b] = [this.#beginOf(n), this.#from.all[n + 1]];
    const isOwn = (k) => this.#how.all[k] === OWN || (this.#how.all[k] >= BUILT_IN && !this.#owners.has(k));
    for (let k = a; k < b; k++) if (isOwn(k)) out.set(this.#targets.all[k], this.#values.at(k));
    if (this.#owners.size)
      for (const [k, step] of this.#owners) if (step === n) out.set(this.#targets.all[k], this.#values.at(k));
    return [...out].filter(([, v]) => v !== LOST).map(([id, v]) => ({ id, v }));
  }
  // The last step before this one, in the same run, that stood at the same address, or -1.
  lastHere(n) {
    this.#check(n);
    this.#sortedByAddress ??= this.#addressOrder();
    const { places, starts, order, keyOf } = this.#sortedByAddress;
    const key = places.get(keyOf(n));
    const at = starts[key] + rank(order, starts[key], starts[key + 1], n);
    return at > starts[key] ? order[at - 1] : -1;
  }
  #addressOrder() {
    const places = new Map();
    const keyOf = (n) => `${this.#runs.all[n]} ${this.#addresses.all[n]}`;
    const keys = new Uint32Array(this.length);
    for (let n = 0; n < this.length; n++) {
      const key = keyOf(n);
      if (!places.has(key)) places.set(key, places.size);
      keys[n] = places.get(key);
    }
    return { places, keyOf, ...byKey(keys, places.size) };
  }
  // The step that was going on at a V8 step.
  stepAt(at) {
    let [low, high] = [0, this.length];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.#at.all[middle] <= at) low = middle + 1;
      else high = middle;
    }
    return low - 1;
  }
}

// The positions of a list sorted by what stands there: those of key k are order[starts[k]] up to order[starts[k + 1]].
function byKey(keys, count) {
  const starts = new Uint32Array(count + 1);
  for (const k of keys) starts[k + 1]++;
  for (let k = 0; k < count; k++) starts[k + 1] += starts[k];
  const next = starts.slice();
  const order = new Uint32Array(keys.length);
  for (let n = 0; n < keys.length; n++) order[next[keys[n]]++] = n;
  return { starts, order };
}
// How many entries between two positions are smaller than a value.
function rank(order, from, to, value) {
  let [low, high] = [from, to];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (order[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low - from;
}
