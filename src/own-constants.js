// Values that a script gives names to and never changes: `var OP = { ADD: 17 }`, `const HEADER = 15`. An
// interpreter that is written with names reads them in every step, and they are no part of what the VM holds.
//
// A variable counts if it was written once with a value that is written in the code, and if V8 says that it is a
// `const` or no second place of the code writes a global variable of that name. What a function was given does not
// count, whoever wrote it down, nor what depends on it, see src/given-values.js. An object counts if the script
// reaches it by its name only: once it was handed to a function or put into another object after the last write into
// it, it may be something that the VM works on. Neither counts if the script writes such a field, or another object
// into the same variable, at a place that did not run or that hung on a branch: with another input it would. And if
// one place of the code makes several objects, either all of them count or none: a VM that runs inside of another one
// can end before it changes its own list of frames.
import { neverRan, writersIn } from './other-ways.js';
import { isFixed, Ref } from './shadow.js';

const LOOKS = /^(freeze|seal|keys|values|entries|hasOwnProperty|getOwnPropertyNames|isArray|isFrozen)$/;
const isPlain = (v) => v !== null && ['number', 'string', 'boolean'].includes(typeof v);
const isNothing = (v) => v === null || v === undefined;
const isScope = (v) => v instanceof Ref && v.what === 'scope';
const isObject = (v) => v instanceof Ref && (v.what === 'object' || v.what === 'Array');

const NEVER = 2 ** 32 - 1; // Later than every step

// When each object was written and handed on for the last time, in 8 bytes for each: a large trace has millions.
class Times {
  // Two numbers for each object, one more than the step. 0 stands for never, and in the first for an unknown object.
  #steps = new Uint32Array(1 << 12);
  know(id) {
    if (id * 2 >= this.#steps.length) {
      const more = new Uint32Array(Math.max(this.#steps.length * 2, id * 2 + 2));
      more.set(this.#steps);
      this.#steps = more;
    }
    this.#steps[id * 2] ||= 1;
  }
  wrote(id, step) {
    this.know(id);
    this.#steps[id * 2] = step + 1;
  }
  handed(id, step) {
    this.know(id);
    this.#steps[id * 2 + 1] = Math.max(this.#steps[id * 2 + 1], step + 1);
  }
  copy() {
    const copy = new Times();
    copy.#steps = this.#steps.slice();
    return copy;
  }
  never(id) {
    this.know(id);
    this.#steps[id * 2 + 1] = NEVER;
  }
  // The step of the last write, if the object was not handed on since. Otherwise nothing.
  get(id) {
    const [written, handed] = [this.#steps[id * 2], this.#steps[id * 2 + 1]];
    return written && handed <= written ? written - 1 : undefined;
  }
  *[Symbol.iterator]() {
    for (let id = 0; id * 2 < this.#steps.length; id++) if (this.get(id) !== undefined) yield [id, this.get(id)];
  }
}

const MOST = 100_000; // Objects that are kept for one name, or for one place that makes them
// Places of the code that write the same field or the same variable, and the objects that were seen there.
class Doubt {
  #ids = new Set();
  #isOver = false;
  constructor(writers) {
    this.waiting = new Set(writers);
    this.isOpen = false; // One of them hung on a branch
  }
  see(id, objects) {
    if (!this.#isOver) this.#ids.add(id);
    else objects.never(id);
    if (this.#ids.size > MOST) this.#isOver = true;
    if (this.#isOver) this.settle(objects);
  }
  settle(objects) {
    for (const id of this.#ids) objects.never(id);
    this.#ids.clear();
  }
  /** The objects that it speaks against, as far as the trace was read. */
  get ids() {
    return this.isOpen || this.waiting.size > 0 ? this.#ids : [];
  }
}

// Collects them while a Shadow goes through a recording: `eyes` are called with what its own are called with.
export class OwnConstants {
  #objects = new Times();
  #places = new Map(); // Variable -> times it was written with a plain value, or Infinity
  #changing = new Set(); // Variables that V8 did not read as a `const`
  #given; // See src/given-values.js
  #now = null;
  #shadow;
  #fields = new Map(); // Name -> Doubt
  #variables = new Map(); // Instruction that reads or writes one -> Doubt
  #filled = new Set(); // Objects and lists that had something in them from the beginning, and those inside of them
  #isLost = false;
  #made = new Map(); // Instruction that makes objects -> their numbers, or null if they are too many
  #named = new Set(); // Names of fields that were written. An object can have the variables of the page as its fields
  #ages = new Map(); // Scope -> the newest object when it was seen first
  constructor(given) {
    this.#given = given;
  }
  watch(shadow, records) {
    this.#shadow = shadow;
    this.writers = writersOf(shadow.codes);
    const { fields, variables } = writersIn(shadow.codes, neverRan(records, shadow.codes));
    for (const [name, writers] of fields) this.#fields.set(name, new Doubt(writers));
    this.#given.variables = variables;
    const made = new Map();
    for (const [instruction, { writers }] of variables) {
      if (writers.length < 2) continue; // Nothing else is ever in it
      if (!made.has(writers)) made.set(writers, new Doubt(writers));
      this.#variables.set(instruction, made.get(writers));
    }
  }
  at(instruction, frame) {
    this.#now = instruction;
    if (instruction.name.startsWith('DeleteProperty')) {
      const object = frame.regs.get(instruction.operands[0])?.node.v;
      if (isObject(object)) this.#objects.never(object.id);
      this.#fields.get(frame.acc.v)?.waiting.delete(instruction);
    }
  }
  #hand(v) {
    if (isObject(v)) this.#objects.handed(v.id, this.#shadow.steps);
  }
  // An object that is read from or written to a place which other code writes as well.
  #doubt(node, object, key) {
    const doubt = isScope(object) ? this.#variables.get(this.#now) : this.#fields.get(key);
    if (!doubt) return undefined;
    if (isObject(object)) doubt.see(object.id, this.#objects);
    if (isObject(node.v)) doubt.see(node.v.id, this.#objects);
    return doubt;
  }
  // Taken out of a list that was made of something else, such as the length of `[...x]`.
  #isWorkedOut(node, seen = new Set()) {
    if (!node.args.length || seen.has(node)) return false;
    seen.add(node);
    if (node.op === 'cell' && this.#shadow.isWorkedOut(node.args[0].v)) return true;
    return node.args.some((a) => this.#isWorkedOut(a, seen));
  }
  #ageOf(scope) {
    if (scope.id === 'global') return 0;
    if (!this.#ages.has(scope.id)) this.#ages.set(scope.id, this.#shadow.newest + 0.5);
    return this.#ages.get(scope.id);
  }
  write(node, { v: object }, { v: key }) {
    const doubt = this.#doubt(node, object, key);
    if (doubt?.waiting.delete(this.#now) || doubt?.isOpen === false) {
      const age = isScope(object) ? this.#ageOf(object) : object.id;
      if (/^(Sta|SetNamed)/.test(this.#now.name)) doubt.isOpen ||= this.#given.isChosen(age);
    }
    const isConstant = isFixed(node) && !this.#given.has(node) && !this.#isWorkedOut(node);
    if (isScope(object)) {
      const place = `${object.id}.${key}`;
      const isKnown = isConstant && isPlain(node.v) && !this.#places.has(place);
      this.#places.set(place, isKnown ? 1 : Infinity);
      return;
    }
    if (typeof key === 'string') this.#named.add(key);
    // One calculated value, or one that was given, and it is no table of constants.
    const isOpen = () => !isConstant || this.#given.isChosen(object.id);
    const isValue = isPlain(node.v) || isNothing(node.v);
    if (isObject(object) && typeof key === 'string' && isValue && isOpen()) this.#objects.never(object.id);
    else if (isObject(object)) this.#objects.wrote(object.id, this.#shadow.steps);
    this.#hand(node.v);
  }
  // An object that comes out of another one, or out of a list by a number that is calculated.
  load(node, { v: object }, key) {
    if (isScope(object) && !this.#now.name.startsWith('LdaImmutable')) this.#changing.add(`${object.id}.${key.v}`);
    if (isObject(object)) this.#objects.know(object.id);
    if (isScope(object) ? isObject(node.v) : key.op === 'const') this.#doubt(node, object, key.v);
    if (isObject(node.v) && !(key.op === 'const' && isScope(object))) this.#hand(node.v);
  }
  // V8 found something that nobody was seen writing: a built-in function did, or it comes from a prototype. What the
  // script wrote down in the braces of an object is in it from the beginning.
  surprise({ v: object }, { v: key }, v, isNew) {
    const isFromBraces = isNew && this.#filled.has(object?.id);
    if (isScope(object)) {
      if (!isNew) this.#places.set(`${object.id}.${key}`, Infinity);
    } else if (isFromBraces) {
      if (isObject(v)) this.#filled.add(v.id);
    } else if (isObject(object) && typeof key === 'string' && isPlain(v)) this.#objects.never(object.id);
  }
  /** Something was written, and nobody knows where. */
  lose() {
    this.#isLost = true;
  }
  enter(passed) {
    for (const node of passed) if (node) this.#hand(node.v);
  }
  call({ args = [], name, kind, length, v }) {
    if (name === 'fresh' && (kind === 'filled object' || length > 0)) this.#filled.add(v.id);
    if (name === 'fresh' && isObject(v)) this.#makes(v);
    if (!LOOKS.test(name)) for (const node of args) this.#hand(node?.v);
  }
  #makes({ id }) {
    const made = this.#made.get(this.#now);
    if (made === null) this.#objects.never(id);
    else if (!made) this.#made.set(this.#now, [id]);
    else if (made.push(id) > MOST) {
      for (const one of made) this.#objects.never(one);
      this.#made.set(this.#now, null);
    }
  }
  // { objects, places }: `objects.get(number)` is the step from which on it is one, `places` a Set
  get found() {
    // The trace can be read on from here, and a doubt can end there.
    if (this.#isLost) return { objects: new Times(), places: new Set() };
    const objects = this.#objects.copy();
    for (const doubt of new Set([...this.#fields.values(), ...this.#variables.values()]))
      for (const id of doubt.ids) objects.never(id);
    for (const id of this.#given.chosen) objects.never(id);
    for (const made of this.#made.values())
      if (made?.length > 1 && made.some((id) => objects.get(id) === undefined))
        for (const id of made) objects.never(id);
    const places = [...this.#places].filter(([place, times]) => times === 1 && this.#isWrittenOnce(place));
    return {
      objects,
      places: new Set(places.map(([place]) => place)),
    };
  }
  #isWrittenOnce(place) {
    if (!place.startsWith('global.')) return !this.#changing.has(place);
    const name = place.slice('global.'.length);
    return this.writers.get(name) === 1 && !this.#named.has(name);
  }
}

// How many places of the code write each global variable.
function writersOf(codes) {
  const globals = new Map();
  for (const { at, constants } of codes.values()) {
    for (const { name, operands } of at.values()) {
      if (name !== 'StaGlobal') continue;
      const key = constants[operands[0]];
      globals.set(key, (globals.get(key) ?? 0) + 1);
    }
  }
  return globals;
}
