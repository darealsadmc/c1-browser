// Values that a script gives names to and never changes: `var OP = { ADD: 17 }`, `const HEADER = 15`. An
// interpreter that is written with names reads them in every step, and they are no part of what the VM holds.
//
// A variable counts if it was written once with a value that is written in the code, and if V8 says that it is a
// `const` or no second place of the code writes a global variable of that name. What a function was given does not
// count, whoever wrote it down: the next call can give something else. An object counts if the script
// reaches it by its name only: once it was handed to a function or put into another object after the last write into
// it, it may be something that the VM works on.
import { isFixed, Ref } from './shadow.js';

const LOOKS = /^(freeze|seal|keys|values|entries|hasOwnProperty|getOwnPropertyNames|isArray|isFrozen)$/;
const isPlain = (v) => v !== null && ['number', 'string', 'boolean'].includes(typeof v);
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
  never(id) {
    this.know(id);
    this.#steps[id * 2 + 1] = NEVER;
  }
  // The step of the last write, if the object was not handed on since. Otherwise nothing.
  get(id) {
    const [written, handed] = [this.#steps[id * 2], this.#steps[id * 2 + 1]];
    return written && handed <= written ? written - 1 : undefined;
  }
}

// Collects them while a Shadow goes through a recording: `eyes` are called with what its own are called with.
export class OwnConstants {
  #objects = new Times();
  #places = new Map(); // Variable -> times it was written with a plain value, or Infinity
  #changing = new Set(); // Variables that V8 did not read as a `const`
  #given = new WeakSet(); // Values that a function was called with
  #now = null;
  #shadow;
  watch(shadow) {
    this.#shadow = shadow;
    this.writers = writersOf(shadow.codes);
  }
  at(instruction) {
    this.#now = instruction;
  }
  #hand(v) {
    if (isObject(v)) this.#objects.handed(v.id, this.#shadow.steps);
  }
  write(node, { v: object }, { v: key }) {
    if (isScope(object)) {
      const place = `${object.id}.${key}`;
      const isKnown = isFixed(node) && isPlain(node.v) && !this.#isGiven(node) && !this.#places.has(place);
      this.#places.set(place, isKnown ? 1 : Infinity);
      return;
    }
    // One calculated value, or one that was given, and it is no table of constants.
    if (isObject(object) && typeof key === 'string' && isPlain(node.v) && (!isFixed(node) || this.#isGiven(node)))
      this.#objects.never(object.id);
    else if (isObject(object)) this.#objects.wrote(object.id, this.#shadow.steps);
    this.#hand(node.v);
  }
  // An object that comes out of another one, or out of a list by a number that is calculated.
  load(node, { v: object }, key) {
    if (isScope(object) && !this.#now.name.startsWith('LdaImmutable')) this.#changing.add(`${object.id}.${key.v}`);
    if (isObject(object)) this.#objects.know(object.id);
    if (isObject(node.v) && !(key.op === 'const' && isScope(object))) this.#hand(node.v);
  }
  enter(passed) {
    for (const node of passed) {
      if (!node) continue;
      this.#hand(node.v);
      this.#given.add(node);
    }
  }
  #isGiven(node) {
    return this.#given.has(node) || node.args.some((a) => this.#isGiven(a));
  }
  call({ args = [], name }) {
    if (!LOOKS.test(name)) for (const node of args) this.#hand(node?.v);
  }
  // { objects, places }: `objects.get(number)` is the step from which on it is one, `places` a Set
  get found() {
    const places = [...this.#places].filter(([place, times]) => times === 1 && this.#isWrittenOnce(place));
    return {
      objects: this.#objects,
      places: new Set(places.map(([place]) => place)),
    };
  }
  #isWrittenOnce(place) {
    if (!place.startsWith('global.')) return !this.#changing.has(place);
    return this.writers.get(place.slice('global.'.length)) === 1;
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
