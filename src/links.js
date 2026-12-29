// Who wrote a value last, for every read in a trace of every step: one number for each, so that "where does this come
// from", "where does it go" and "who else touched this object" are walks over arrays (layer 4 of docs/SPEED.md).
//
// A place is one property of one object or one variable of a closure. What a stretch (src/step-check.js) reads and
// writes there is an event. Between the stretches of one function the registers are linked in the same way.
//
// Built-in functions write without a bytecode. A read behind a call that may have changed the object says so (MAYBE).
import { Ref, stepsOf } from './shadow.js';
import { StepCheck } from './step-check.js';

export const NOBODY = 0xffffffff; // Nobody who was seen: it was there before, or a literal or a built-in made it
export const CALLER = 0xfffffffe; // It is an argument
export const [READ, WRITE, MAYBE] = [0, 1, 2]; // MAYBE: a read, and `writer` called a built-in with this object

const FIRST = 1 << 12;
const MOST_ENTRIES = 1 << 22; // Of a list that is kept as a list
// Built-in functions that do not change what they are given. `about` is the name that V8 itself has for it.
// The ones that use a pattern are not here (test, exec, match, replace): they write its lastIndex.
const QUIET = new Set(
  `Number at charAt charCodeAt codePointAt concat create endsWith entries fromCharCode get has hasOwnProperty includes indexOf isArray
  join keys lastIndexOf map forEach filter reduce some every find findIndex slice startsWith subarray substr substring
  toString valueOf values`.split(/\s+/),
);

class Column {
  length = 0;
  constructor(Type) {
    this.data = new Type(FIRST);
  }
  push(v) {
    if (this.length === this.data.length) {
      const more = new this.data.constructor(this.length * 2);
      more.set(this.data);
      this.data = more;
    }
    this.data[this.length++] = v;
  }
}

export class Links {
  #entries = []; // Object -> list: entry -> place
  #names = new Map(); // Object -> Map: name -> place
  #changed = []; // Object -> the event before which a built-in may have changed it, and
  #changer = []; // the stretch that called it
  #events = { stretch: new Column(Uint32Array), place: new Column(Uint32Array), writer: new Column(Uint32Array) };
  #kinds = new Column(Uint8Array);
  #last = new Column(Uint32Array); // Place -> the event that wrote it last + 1
  #writer = new Column(Uint32Array); // Place -> the stretch of that event
  #owners = new Column(Uint32Array); // Place -> object
  #keys = []; // Place -> name or number of the entry
  #inputs = new Column(Uint32Array);
  #begins = new Uint32Array(FIRST); // Stretch -> its first number in #inputs
  #ways = []; // Way -> { reads, writes }: registers

  constructor(records, bytes = stepsOf(records), options = {}) {
    const eyes = {
      touch: (object, key, isWrite, f) => {
        if (!(object instanceof Ref)) return;
        this.#event(f.stretch, this.#place(object.id, key), object.id, isWrite);
        if (isWrite && key === 'length') this.#change(object, f); // Entries can be gone
      },
      scope: (number, slot, isWrite, f) => this.#event(f.stretch, this.#place(number, slot), number, isWrite),
      call: (target, given, hasReceiver, f) => this.#call(target, given, hasReceiver, f),
      resized: (name, list, before, given, f) => this.#resized(name, list, before, given, f),
      resume: (f, before) => (f.writers = before.writers),
      close: (stretch, way, f) => this.#close(stretch, way, f),
    };
    this.check = new StepCheck(records, bytes, eyes, options);
  }
  /** Reads the trace. With `goesOn` also behind holes, where nothing is certain about who wrote last. */
  run(options) {
    this.check.run(undefined, options).end();
    return this;
  }

  get events() {
    return this.#kinds.length;
  }
  /** What event `n` was: { stretch, place, kind, writer }. For a write, `writer` is who wrote there before. */
  event(n) {
    const { stretch, place, writer } = this.#events;
    return { stretch: stretch.data[n], place: place.data[n], kind: this.#kinds.data[n], writer: writer.data[n] };
  }
  /** The columns of all events, for loops over them. */
  get columns() {
    const { stretch, place, writer } = this.#events;
    const of = ({ data }) => data.subarray(0, this.events);
    return { stretch: of(stretch), place: of(place), writer: of(writer), kind: of(this.#kinds) };
  }
  /** { object, key } of a place: the numbers of the object or scope, and the name, the entry or the slot. */
  placeOf(place) {
    return { object: this.#owners.data[place], key: this.#keys[place] };
  }
  get places() {
    return this.#owners.length;
  }
  /** The registers that a stretch needs from before, as [name, the stretch of the same function that wrote it last]. */
  inputsOf(stretch) {
    const way = this.check.way[stretch];
    const { reads, names } = this.#ways[way];
    const begin = this.#begins[stretch];
    return reads.map((register, n) => [names[register], this.#inputs.data[begin + n]]);
  }
  /** Bytes in arrays, without the names. */
  get bytes() {
    const places = [this.#last, this.#writer, this.#owners];
    const columns = [...Object.values(this.#events), this.#kinds, ...places, this.#inputs];
    return columns.reduce((sum, { data }) => sum + data.byteLength, this.#begins.byteLength);
  }

  #place(object, key) {
    if (typeof key === 'number' && key >= 0 && key < MOST_ENTRIES && Number.isInteger(key)) {
      const entries = (this.#entries[object] ??= []);
      return (entries[key] ??= this.#newPlace(object, key));
    }
    // An object as a name becomes a text that is not known here, and so does a symbol. They share a place.
    const name = key instanceof Ref || typeof key === 'symbol' ? null : key === null ? 'null' : String(key);
    let names = this.#names.get(object);
    if (!names) this.#names.set(object, (names = new Map()));
    let place = names.get(name);
    if (place === undefined) names.set(name, (place = this.#newPlace(object, name)));
    return place;
  }
  #newPlace(object, key) {
    this.#last.push(0);
    this.#writer.push(NOBODY);
    this.#owners.push(object);
    this.#keys.push(key);
    return this.#owners.length - 1;
  }
  #event(stretch, place, object, isWrite) {
    const { events } = this;
    const last = this.#last.data[place];
    const isChanged = this.#changed[object] !== undefined && this.#changed[object] >= last;
    this.#events.stretch.push(stretch);
    this.#events.place.push(place);
    this.#events.writer.push(isChanged ? this.#changer[object] : this.#writer.data[place]);
    this.#kinds.push(isWrite ? WRITE : isChanged ? MAYBE : READ);
    if (!isWrite) return;
    this.#last.data[place] = events + 1;
    this.#writer.data[place] = stretch;
  }
  #call(target, given, hasReceiver, f) {
    if (!(target instanceof Ref) || target.what === 'function' || QUIET.has(target.about)) return;
    // What these two do to a list is known, see #resized(). What they are given they leave alone.
    const isExact = hasReceiver && target.what === 'native' && /^(push|pop)$/.test(target.about);
    if (isExact && given[0] instanceof Ref && given[0].what === 'Array') return;
    for (const v of given) if (v instanceof Ref) this.#change(v, f);
  }
  #change({ id }, f) {
    this.#changed[id] = this.events;
    this.#changer[id] = f.stretch;
  }
  #resized(name, list, before, given, f) {
    if (list.what !== 'Array' || !/^(push|pop)$/.test(name)) return;
    if (before === undefined) {
      this.#change(list, f);
      return;
    }
    const touch = (key, isWrite) => this.#event(f.stretch, this.#place(list.id, key), list.id, isWrite);
    if (name === 'push') for (let n = 0; n < given; n++) touch(before + n, true);
    else if (before > 0) {
      touch(before - 1, false);
      touch(before - 1, true); // It is gone afterwards
    }
    touch('length', true);
  }

  // Which registers a way reads before it writes them, and which it writes.
  #registersOf(way, program) {
    const reads = new Set();
    const writes = new Set();
    for (const offset of this.check.ways[way].offsets) {
      const uses = program.uses(offset);
      for (const register of uses.reads) if (!writes.has(register)) reads.add(register);
      for (const register of uses.writes) writes.add(register);
    }
    return { reads: [...reads], writes: [...writes], names: program.names };
  }
  #close(stretch, way, f) {
    const { reads, writes } = (this.#ways[way] ??= this.#registersOf(way, f.program));
    if (stretch >= this.#begins.length) {
      const more = new Uint32Array(Math.max(this.#begins.length * 2, stretch + 1));
      more.set(this.#begins);
      this.#begins = more;
    }
    this.#begins[stretch] = this.#inputs.length;
    f.writers ??= f.program.names.map((name) => (/^(a\d+|<this>)$/.test(name) ? CALLER : NOBODY));
    for (const register of reads) this.#inputs.push(f.writers[register]);
    for (const register of writes) f.writers[register] = stretch;
  }
}
