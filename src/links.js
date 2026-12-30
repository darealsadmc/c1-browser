// Who wrote a value last, for every read in a trace of every step: one number for each, so that "where does this come
// from", "where does it go" and "who else touched this object" are walks over arrays (layer 4 of docs/SPEED.md).
//
// A place is one property of one object or one variable of a closure. What a stretch (src/step-check.js) reads and
// writes there is an event. Between the stretches of one function the registers are linked in the same way. A list that
// V8 shifts, splices, turns round or sorts keeps its places: they move with what is in them, so the writer of a value
// is still who put it there.
//
// Much changes an object without a bytecode that names it. A read is certain (READ) only if
//
//   nothing happened since the write that could have changed the place, as far as the rules in Doubts go, and
//   V8 gave for the read what the write put there.
//
// Otherwise it says so (MAYBE). The second is asked of every read, so it also finds what no rule here knows. What is
// left open: something unknown wrote the same value once more. test/link-traps.js has the scripts that try to fool it.
import { indexOf, ViewsOfBytes } from './link-bytes.js';
import { OTHER, Ref, isSame, stepsOf } from './shadow.js';
import { isReading, isWriting, StepCheck } from './step-check.js';

export const NOBODY = 0xffffffff; // Nobody who was seen: it was there before, or a literal or a built-in made it
export const CALLER = 0xfffffffe; // It is an argument
export const [READ, WRITE, MAYBE] = [0, 1, 2]; // MAYBE: a read, and `writer` is the last one who could have written

const FIRST = 1 << 12;
const MOST_ENTRIES = 1 << 22; // Of a list that is kept as a list
const words = (text) => new Set(text.split(/\s+/));
// Built-in functions that change nothing that they are given. `about` is the name that V8 itself has for it. The ones
// that use a pattern are not here (test, exec, match, replace): they write its lastIndex.
const QUIET = words(
  `Number String Boolean at charAt charCodeAt codePointAt concat create endsWith entries fromCharCode get has
  hasOwnProperty includes indexOf isArray join keys lastIndexOf map forEach filter reduce some every find findIndex slice
  startsWith subarray substr substring toString valueOf values imul floor ceil round abs min max pow random log now
  hasOwn is getPrototypeOf getOwnPropertyNames getOwnPropertyDescriptor isInteger isSafeInteger isNaN isFinite parseInt
  parseFloat trim toLowerCase toUpperCase stringify split padStart padEnd repeat`,
);
// These change the object that they are called on, and nothing that they are given. `set` and `add` are not here, since
// Reflect and Atomics have them too.
const OWN_ONLY = words(
  `push pop shift unshift splice sort reverse fill copyWithin setUint8 setInt8 setUint16 setInt16 setUint32 setInt32
  setFloat32 setFloat64 next`,
);
// Behind these a write can do nothing, or something else than to write.
const CLOSES = words('freeze seal preventExtensions defineProperty defineProperties __defineGetter__ __defineSetter__');
const CALLS_ON = words('apply call construct');
// These call what they are given.
const CALLS_BACK = words('map forEach filter reduce some every find findIndex sort stringify split');
const MOVES = words('push pop shift unshift splice reverse sort');
const MOST_GIVEN = 300; // Entries of a list that a function is called with
const PROTOTYPES = words('create setPrototypeOf');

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
const isNative = (v) => v instanceof Ref && v.what === 'native';
// A bound function of V8. The trace does not say which one, and not what it is bound to.
const isHidden = (v) => v instanceof Ref && v.what === 'bound' && !v.about;
// A function whose steps are in the trace, bound or not.
const isOfScript = (v) => v instanceof Ref && (v.what === 'function' || (v.what === 'bound' && !!v.about));
const isCallable = (v) => isNative(v) || isOfScript(v) || isHidden(v);
const isObject = (v) => v instanceof Ref && v.what !== 'text';
const valueKey = (v) => (v instanceof Ref ? v.id : typeof v === 'symbol' ? undefined : `${typeof v} ${String(v)}`);

export class Links {
  #entries = []; // Object -> list: entry -> place
  #names = new Map(); // Object -> Map: name -> place
  #changed = []; // Object -> the event before which something may have changed it, and
  #changer = []; // the stretch that did it, and
  #reason = []; // what it did, in a word
  /** Why reads are uncertain: Map: word -> how many. */
  reasons = new Map();
  // The same for all objects, and for all variables.
  #all = { objects: { event: -1, stretch: NOBODY, why: '' }, scopes: { event: -1, stretch: NOBODY, why: '' } };
  // When something may have changed an object (or all of them), and when V8 last said how long a list is. A length that
  // is older than a change says nothing about where the entries of the list are.
  #tick = 0;
  #changedAt = new Map();
  #allChangedAt = 0;
  #measuredAt = new Map();
  #loose = new Set(); // Objects of which no read is certain any more
  #arguments = new Set(); // Those that share their entries with the parameters
  #doubted = new Set(); // Places where something may have happened since the write
  #parents = new Set(); // Objects that are the prototype of another one
  #inherited = new Set(); // Names that were written in one of them
  #hasInheritedEntries = false;
  #globals = new Set(); // Names that were written as variables of the page
  #sorted = new Map(); // List that V8 sorted -> Map: value -> the places that have it
  #views = new ViewsOfBytes();
  #hasProxies = false;
  #why; // Why the read that was looked at last is uncertain
  #hasWith = false;
  #events = { stretch: new Column(Uint32Array), place: new Column(Uint32Array), writer: new Column(Uint32Array) };
  #kinds = new Column(Uint8Array);
  #last = new Column(Uint32Array); // Place -> the event that wrote it last + 1
  #writer = new Column(Uint32Array); // Place -> the stretch of that event
  #owners = new Column(Uint32Array); // Place -> object
  #keys = []; // Place -> name or number of the entry
  #values = []; // Place -> what was written last
  #inputs = new Column(Uint32Array);
  #begins = new Uint32Array(FIRST); // Stretch -> its first number in #inputs
  #ways = []; // Way -> { reads, writes }: registers

  /**
   * `compares`: whether each read is held against what was written, which only a test switches off.
   * `wants(object, key)` is asked at every read of a property, and `told(object, key, answer)` gets
   * { v, writer, kind, why } when it is over. `follows` is for who keeps something of its own for each place:
   * `gave(place, kind, isUnseen, frame)` when a read is over, `wrote(place, frame, n)` when a place got the
   * accumulator, or number `n` of what a call was given, or nothing that anybody chose if `n` is null, and
   * `took(place, isKnown, frame)` when the call that is over gave what was there.
   */
  constructor(records, bytes = stepsOf(records), { compares = true, wants, told, follows, ...options } = {}) {
    Object.assign(this, { compares, wants, told, follows });
    const eyes = {
      touch: (object, key, isWrite, f) => isObject(object) && this.#touch(object, key, isWrite, f),
      scope: (number, slot, isWrite, f) => {
        const place = this.#place(number, slot);
        this.#touchPlace(place, null, isWrite, f);
        if (isWrite) this.follows?.wrote(place, f);
      },
      call: (target, given, hasReceiver, f, offset) => this.#call(target, given, hasReceiver, f, offset),
      calls: () => this.events,
      resized: (...all) => this.#resized(...all),
      failed: (list, f) => isObject(list) && this.#change(list, f, 'error'),
      grown: (list, isKnown, f) => this.#grown(list, isKnown, f),
      gave: (v, f) => this.#gave(v, f),
      special: (name, f, i) => this.#special(name, f, i),
      enter: (f, caller) => this.#enter(caller),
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
  /**
   * { object, key } of a place: the number of the object or scope that it was first met in, and the name, the entry or
   * the slot that it had there. An entry of a list can have moved since.
   */
  placeOf(place) {
    return { object: this.#owners.data[place], key: this.#keys[place] };
  }
  /** The place that an entry of an object has now, or undefined if it was never read or written. */
  placeNow(object, key) {
    const { id } = this.#views.get(object);
    const at = this.#views.entry(object, key);
    return typeof at === 'number' ? this.#entries[id]?.[at] : this.#names.get(id)?.get(String(at));
  }
  /** What was read or written there last. */
  valueAt(place) {
    return this.#values[place];
  }
  /** Whether nothing can have changed a place of an object since it was written last. */
  isCertain(place, { id }) {
    if (this.#loose.has(id) || this.#sorted.has(id)) return false;
    const changed = Math.max(this.#changed[id] ?? -1, this.#all.objects.event);
    if (place === undefined) return changed < 0;
    return this.#last.data[place] > changed && !this.#doubted.has(place);
  }
  /** All places of an object that were read or written. */
  placesIn(object) {
    const { id } = this.#views.get(object);
    return [...(this.#entries[id] ?? []), ...(this.#names.get(id)?.values() ?? [])].filter((p) => p !== undefined);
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
  /** Bytes in arrays, without the names and the values. */
  get bytes() {
    const places = [this.#last, this.#writer, this.#owners];
    const columns = [...Object.values(this.#events), this.#kinds, ...places, this.#inputs];
    return columns.reduce((sum, { data }) => sum + data.byteLength, this.#begins.byteLength);
  }

  // ---- Places
  #place(object, key) {
    if (typeof key === 'number' && key >= 0 && key < MOST_ENTRIES && Number.isInteger(key)) {
      const entries = (this.#entries[object] ??= []);
      return (entries[key] ??= this.#newPlace(object, key));
    }
    // An object as a name becomes a text that is not known here, and so does a symbol. They share a place.
    const name = isUnknownName(key) ? null : String(key);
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
    this.#values.push(OTHER);
    return this.#owners.length - 1;
  }

  // ---- Reads and writes
  #touch(object, name, isWrite, f) {
    const key = indexOf(name);
    const { id } = this.#views.get(object);
    const place = this.#place(id, this.#views.entry(object, key));
    this.#touchPlace(place, object, isWrite, f);
    if (!isWrite) {
      const why = this.#openBy(object, key, place);
      if (why) this.#doubt(f, why);
      f.name = key;
      f.object = object;
      f.asked = this.wants?.(object, key) ? { why: this.#why } : null;
      return;
    }
    this.#values[place] = this.#views.kept(object, f.acc);
    this.follows?.wrote(place, f);
    if (isUnknownName(key)) this.#changeBytes(object, f, 'unknown name');
    else if (key === 'length') this.#cut(object, f);
    else for (const other of this.#views.others(object, { isEntry: true })) this.#change(other, f, 'same bytes');
    if (key === '__proto__') this.#isParent(f.acc);
    if (this.#parents.has(object.id)) this.#inherit(key);
    if (this.#arguments.has(object.id)) this.#changeAll('scopes', f, 'arguments');
  }
  // Behind a shorter length the entries are gone. If V8 did not do it, they are not: so nothing is certain of them.
  #cut(list, f) {
    const entries = this.#entries[list.id];
    if (list.what !== 'Array' || !Number.isInteger(f.acc) || this.#sorted.has(list.id)) {
      this.#change(list, f, 'length');
      return;
    }
    for (let n = f.acc; n < (entries?.length ?? 0); n++) if (entries[n] !== undefined) this.#doubted.add(entries[n]);
    this.#measure(list);
  }
  // What is known of this object or this name that no event tells, in a word.
  #openBy({ id, what }, key, place) {
    if (this.#loose.has(id)) return 'closed, a Proxy or arguments';
    if (isUnknownName(key)) return 'unknown name';
    if (what === 'object' && this.#globals.has(String(key))) return 'global'; // It could be the global object
    return this.#writer.data[place] === NOBODY && this.#inherited.has(String(key)) ? 'prototype' : undefined;
  }
  #touchPlace(place, object, isWrite, f) {
    const { events } = this;
    const last = this.#last.data[place];
    const all = object ? this.#all.objects : this.#all.scopes;
    let { event: changed, stretch: changer, why } = all;
    if (object && this.#changed[object.id] >= changed)
      [changed, changer, why] = [this.#changed[object.id], this.#changer[object.id], this.#reason[object.id]];
    const isChanged = changed >= last || this.#doubted.has(place);
    if (changed < last) [changer, why] = [this.#writer.data[place], 'deleted or cut'];
    this.#events.stretch.push(f.stretch);
    this.#events.place.push(place);
    this.#events.writer.push(isChanged ? changer : this.#writer.data[place]);
    this.#kinds.push(isWrite ? WRITE : isChanged ? MAYBE : READ);
    if (!isWrite) {
      f.reading = events;
      this.#why = undefined;
      if (isChanged) this.#count(why);
      return;
    }
    f.wrote = object;
    if (this.#doubted.size) this.#doubted.delete(place);
    this.#last.data[place] = events + 1;
    this.#writer.data[place] = f.stretch;
    this.#values[place] = f.acc;
  }
  #doubt({ reading }, why) {
    if (!(reading >= 0) || this.#kinds.data[reading] !== READ) return;
    this.#kinds.data[reading] = MAYBE;
    this.#count(why);
  }
  #count(why) {
    this.#why = why;
    this.reasons.set(why, (this.reasons.get(why) ?? 0) + 1);
  }
  // V8 said what a read or a call gave.
  #gave(v, f) {
    const { reading, asked, object, name } = f;
    this.#why = asked?.why;
    this.#compare(v, f);
    if (this.follows && reading >= 0) {
      const { place, kind, writer } = this.event(reading);
      this.follows.gave(place, kind, writer === NOBODY && !this.#last.data[place], f);
    }
    if (!asked || !(reading >= 0)) return;
    f.asked = null;
    const { kind, writer } = this.event(reading);
    this.told(object, name, { v, writer, kind, why: kind === MAYBE ? this.#why : undefined });
  }
  #compare(v, f) {
    const { reading, name, made } = f;
    if (made) {
      f.made = null;
      made(v);
    }
    if (!(reading >= 0)) return;
    f.reading = -1;
    f.name = undefined;
    if (isObject(v)) this.#learn(v, name, f);
    if (name === 'length' && typeof v === 'number') this.#measure(f.object);
    if (this.#kinds.data[reading] !== READ) {
      this.#findSorted(v, reading);
      return;
    }
    const place = this.#events.place.data[reading];
    if (!this.compares || this.#events.writer.data[reading] === NOBODY) return;
    const put = this.#values[place];
    if (put !== OTHER && v !== OTHER && !isSame(put, v)) this.#doubt({ reading }, 'another value');
  }
  // What some names say about the object that is there.
  #learn(v, name, f) {
    if (name === 'prototype' || name === '__proto__') this.#isParent(v);
    if (name === 'proxy' && this.#hasProxies) this.#loose.add(v.id);
    if (name === 'buffer') this.#uncertain(this.#views.behind(f.object, v), f, 'same bytes');
  }
  // Another function begins while this one waits for a read or has just written: a getter, a setter, or toString.
  #enter(caller) {
    if (!caller) return;
    if (isReading(caller)) {
      this.#doubt(caller, 'getter');
      if (caller.asked) caller.asked.why ??= 'getter';
    }
    if (isWriting(caller) && caller.wrote) this.#loose.add(caller.wrote.id);
  }
  #grown(list, isKnown, f) {
    if (list.what !== 'Array') return;
    const place = this.#place(list.id, 'length');
    if (isKnown && this.#isMeasured(list)) this.#write(place, list, f, OTHER);
    else this.#doubted.add(place);
  }
  #write(place, object, f, v, n = null) {
    this.#touchPlace(place, object, true, f);
    this.#values[place] = v;
    this.follows?.wrote(place, f, n);
  }

  // ---- What changes without a bytecode that says so
  #change({ id }, f, why) {
    this.#changed[id] = this.events;
    this.#changer[id] = f.stretch;
    this.#reason[id] = why;
    this.#changedAt.set(id, ++this.#tick);
    this.#sorted.delete(id);
  }
  #measure({ id }) {
    this.#measuredAt.set(id, ++this.#tick);
  }
  #isMeasured({ id }) {
    return (this.#measuredAt.get(id) ?? 0) >= Math.max(this.#changedAt.get(id) ?? 0, this.#allChangedAt);
  }
  // The same for all that show its bytes.
  #changeBytes(object, f, why) {
    this.#uncertain([object, ...this.#views.others(object)], f, why);
  }
  #uncertain(objects, f, why) {
    for (const object of objects) this.#change(object, f, why);
  }
  #changeAll(what, f, why) {
    this.#all[what] = { event: this.events, stretch: f.stretch, why };
    if (what === 'objects') this.#allChangedAt = ++this.#tick;
    this.#sorted.clear();
  }
  #isParent(v) {
    if (!isObject(v) || this.#parents.has(v.id)) return;
    this.#parents.add(v.id);
    for (const name of this.#names.get(v.id)?.keys() ?? []) this.#inherit(name);
    for (const entry in this.#entries[v.id] ?? []) this.#inherit(entry);
  }
  #inherit(name) {
    this.#inherited.add(String(name));
    if (/^\d+$/.test(String(name))) this.#hasInheritedEntries = true;
  }
  #special(name, f, { operands: [first] }) {
    if (name === 'StaGlobal') this.#globals.add(String(f.program.code.constants[first]));
    if (name === 'StaLookupSlot') {
      this.#changeAll('scopes', f, 'eval');
      this.#globals.add(String(f.program.code.constants[first]));
      if (this.#hasWith) this.#changeAll('objects', f, 'with');
    }
    if (name === 'CreateWithContext') this.#hasWith = true;
    // What is written into it is written into the parameters as well, and the other way round.
    if (name === 'CreateMappedArguments')
      f.made = (v) => isObject(v) && this.#loose.add(v.id) && this.#arguments.add(v.id);
    if (!name.startsWith('Delete')) return;
    const object = f.R[f.program.slot(first)];
    if (!isObject(object)) return;
    const key = indexOf(f.acc);
    if (isUnknownName(key)) {
      this.#change(object, f, 'unknown name');
      return;
    }
    const place = this.#place(object.id, key);
    this.#write(place, object, f, OTHER);
    this.#doubted.add(place); // It can have failed, and a prototype can show behind it
  }
  #call(target, given, hasReceiver, f, offset) {
    if (!(target instanceof Ref) || target.what === 'function') return;
    if (f.program.code.at.get(offset).name.startsWith('Construct')) this.#construct(target, given, f);
    // What happens to a list that it is called on is known when it is over, see #resized().
    const [list] = given;
    const isMoving = hasReceiver && isNative(target) && list instanceof Ref && list.what === 'Array';
    if (!isMoving || !MOVES.has(target.about)) this.#runs(target, given, hasReceiver, f);
  }
  // A function runs that nobody sees at work. `given` is null if nobody knows what it was given.
  #runs(target, given, hasReceiver, f) {
    const { what, about } = target;
    if (isOfScript(target)) return; // Its steps are in the trace
    if (isHidden(target) || !given) {
      if (!given && isNative(target) && QUIET.has(about) && !CALLS_BACK.has(about)) return;
      this.#changeAll('objects', f, `${what} ${about}`);
      return;
    }
    if (!isNative(target)) {
      for (const v of given) if (isObject(v)) this.#change(v, f, what);
      return;
    }
    if (hasReceiver && CALLS_ON.has(about)) {
      this.#runsOn(about, given, f);
      return;
    }
    if (about === 'bind') return; // What comes out of it is a bound function, see isHidden()
    this.#learnFrom(about, given, f);
    const values = hasReceiver ? given.slice(1) : given;
    const isCalling = values.some((v) => isHidden(v) || (isNative(v) && !QUIET.has(v.about)));
    if (isCalling) this.#changeAll('objects', f, `${about} of a built-in`);
    if (QUIET.has(about)) return;
    for (const v of hasReceiver && OWN_ONLY.has(about) ? given.slice(0, 1) : given)
      if (isObject(v)) this.#changeBytes(v, f, about);
  }
  // f.call(self, ...values), f.apply(self, list), and Reflect.apply(f, self, list). Reflect.construct(f, list) as well.
  #runsOn(about, [first, ...more], f) {
    const isReflect = !isCallable(first);
    const target = isReflect ? more.shift() : first;
    if (!isCallable(target)) return;
    const self = about === 'construct' ? undefined : more.shift();
    const values = about === 'call' ? more : this.#valuesIn(more[0]);
    if (values) this.#runs(target, [self, ...values], true, f);
    else if (isNative(target) && OWN_ONLY.has(target.about) && !CALLS_BACK.has(target.about)) {
      if (isObject(self)) this.#changeBytes(self, f, target.about);
    } else this.#runs(target, null, true, f);
  }
  // What is in a list, if all of it is known, or null.
  #valuesIn(list) {
    if (list === undefined || list === null) return [];
    if (!isObject(list) || list.what !== 'Array') return null;
    const length = this.check.lengthOf(list);
    const entries = this.#entries[list.id] ?? [];
    if (!(length <= MOST_GIVEN) || !this.#isMeasured(list) || this.#loose.has(list.id)) return null;
    const values = [];
    for (let n = 0; n < length; n++) {
      if (entries[n] === undefined || !this.#isKnown(entries[n], list.id)) return null;
      values.push(this.#values[entries[n]]);
    }
    return values;
  }
  // Whether the last write to a place is what is in it now, and what it wrote.
  #isKnown(place, id) {
    const changed = Math.max(this.#changed[id] ?? -1, this.#all.objects.event);
    return this.#last.data[place] > changed && !this.#doubted.has(place) && this.#values[place] !== OTHER;
  }
  // What some functions say about the objects that they are given.
  #learnFrom(about, given, f) {
    if (PROTOTYPES.has(about)) for (const v of given) this.#isParent(v);
    if (CLOSES.has(about)) for (const v of given) if (isObject(v)) this.#loose.add(v.id);
    if (about === 'revocable') this.#hasProxies = true;
    if (about !== 'subarray') return;
    const [from, first] = given;
    f.made = (v) => this.#uncertain(this.#views.part(from, first, v), f, 'same bytes');
  }
  #construct({ about }, given, f) {
    const [first, start] = given;
    if (about === 'Proxy') {
      for (const v of given) if (isObject(v)) this.#loose.add(v.id);
      f.made = (v) => isObject(v) && this.#loose.add(v.id);
    } else if (isObject(first) && first.what !== 'Array')
      f.made = (v) => this.#uncertain(this.#views.made(v, first, start, about), f, 'same bytes');
  }

  // ---- Lists that V8 changes by itself
  #resized(name, list, before, given, f, values, since) {
    if (list.what !== 'Array') return;
    const isMeasured = before !== undefined && this.#isMeasured(list);
    const isKnown = isMeasured && values && !this.#isLoose(list) && !this.#wasWritten(list, since);
    const isMoved = isKnown && this.#move(name, list, before, values, f);
    if (!isMoved) this.#change(list, f, name);
    if (isMoved || (/^(push|unshift)$/.test(name) && typeof f.acc === 'number')) this.#measure(list);
    if (!isMoved) return;
    if (/^(reverse|sort)$/.test(name)) return;
    this.#write(this.#place(list.id, 'length'), list, f, OTHER);
  }
  // Its entries are not all known, or some of them can come from a prototype.
  #isLoose({ id }) {
    return this.#loose.has(id) || this.#sorted.has(id) || this.#hasInheritedEntries;
  }
  // Whether a function that V8 called meanwhile wrote into the list.
  #wasWritten({ id }, since) {
    if (this.#changed[id] >= since) return true;
    const { place } = this.#events;
    for (let n = since; n < this.events; n++)
      if (this.#kinds.data[n] === WRITE && this.#owners.data[place.data[n]] === id) return true;
    return false;
  }
  #move(name, list, before, values, f) {
    if (before > MOST_ENTRIES) return false;
    const entries = (this.#entries[list.id] ??= []);
    entries.length = before;
    const put = (at) => values.forEach((v, n) => this.#write(this.#place(list.id, at + n), list, f, v, n + 1));
    switch (name) {
      case 'push':
        put(before);
        return true;
      case 'pop':
        if (before > 0) {
          const place = this.#place(list.id, before - 1);
          this.follows?.took(place, this.isCertain(place, list), f);
          this.#touchPlace(place, list, false, f);
          this.#gave(f.acc, f);
          this.#write(place, list, f, undefined); // It is gone afterwards
        }
        return true;
      case 'shift':
        this.follows?.took(entries[0], this.isCertain(entries[0], list), f);
        entries.shift();
        return true;
      case 'unshift':
        entries.unshift(...values.map(() => undefined));
        put(0);
        return true;
      case 'reverse':
        entries.reverse();
        return true;
      case 'sort':
        return this.#sort(list, entries);
      default:
        return this.#splice(list, entries, values, f);
    }
  }
  #splice(list, entries, values, f) {
    const isWhole = (v) => v === undefined || Number.isInteger(v);
    if (!values.length || !values.slice(0, 2).every(isWhole)) return false;
    const [start, count, ...more] = values;
    const gone = values.length === 1 ? entries.splice(start ?? 0) : entries.splice(start ?? 0, count ?? 0);
    const at = Math.min(start < 0 ? Math.max(entries.length + gone.length + start, 0) : (start ?? 0), entries.length);
    entries.splice(at, 0, ...more.map(() => undefined));
    more.forEach((v, n) => this.#write(this.#place(list.id, at + n), list, f, v, n + 3));
    if (isObject(f.acc) && f.acc.what === 'Array') this.#entries[f.acc.id] = gone;
    return true;
  }
  // Sorting only moves values. So the place of a value is found again when it is read, if no other writer put the same
  // value into the list.
  #sort({ id }, entries) {
    const places = new Map();
    for (let n = 0; n < entries.length; n++) {
      const place = entries[n];
      const key = place !== undefined && this.#isKnown(place, id) ? valueKey(this.#values[place]) : undefined;
      if (key === undefined) return false; // It could be the same as one that is known
      if (!places.has(key)) places.set(key, []);
      places.get(key).push(place);
    }
    this.#change({ id }, { stretch: NOBODY }, 'sort');
    this.#entries[id] = [];
    this.#sorted.set(id, places);
    return true;
  }
  #findSorted(v, reading) {
    const object = this.#owners.data[this.#events.place.data[reading]];
    const places = this.#sorted.get(object)?.get(valueKey(v));
    if (!places) return;
    const writers = new Set(places.map((place) => this.#writer.data[place]));
    if (writers.size !== 1 || typeof this.#keys[this.#events.place.data[reading]] !== 'number') return;
    this.#events.writer.data[reading] = [...writers][0];
    this.#kinds.data[reading] = READ;
    this.reasons.set('sort', this.reasons.get('sort') - 1);
  }

  // ---- Registers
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

const isUnknownName = (key) => key instanceof Ref || typeof key === 'symbol';
