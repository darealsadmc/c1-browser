// Values that a script gives names to and never changes: `var OP = { ADD: 17 }`, `const HEADER = 15`. An interpreter
// that is written with names reads them in every step, and they are no part of what the VM holds.
//
// A variable counts if it was written once with a value that is written in the code, and if V8 says that it is a `const`
// or no second place of the code writes a global variable of that name. An object counts if the script reaches it by its
// name only: once it was handed to a function or put into another object after the last write into it, it may be
// something that the VM works on.
import { isFixed, Ref } from './shadow.js';

const LOOKS = /^(freeze|seal|keys|values|entries|hasOwnProperty|getOwnPropertyNames|isArray|isFrozen)$/;
const isPlain = (v) => v !== null && ['number', 'string', 'boolean'].includes(typeof v);
const isScope = (v) => v instanceof Ref && v.what === 'scope';
const isObject = (v) => v instanceof Ref && (v.what === 'object' || v.what === 'Array');

// Collects them while a Shadow goes through a recording: `eyes` are called with what its own are called with.
export class OwnConstants {
  #objects = new Map(); // Number -> { written, handed }: the steps of the last time
  #places = new Map(); // Variable -> times it was written with a plain value, or Infinity
  #changing = new Set(); // Variables that V8 did not read as a `const`
  #now = null;
  #shadow;
  watch(shadow) {
    this.#shadow = shadow;
    this.writers = writersOf(shadow.codes);
  }
  at(instruction) {
    this.#now = instruction;
  }
  #of(v) {
    let object = this.#objects.get(v.id);
    if (!object) this.#objects.set(v.id, (object = { written: 0, handed: -1 }));
    return object;
  }
  #hand(v) {
    if (isObject(v)) this.#of(v).handed = this.#shadow.steps;
  }
  write(node, { v: object }, { v: key }) {
    if (isScope(object)) {
      const place = `${object.id}.${key}`;
      const isKnown = isFixed(node) && isPlain(node.v) && !this.#places.has(place);
      this.#places.set(place, isKnown ? 1 : Infinity);
      return;
    }
    if (isObject(object)) this.#of(object).written = this.#shadow.steps;
    this.#hand(node.v);
  }
  // An object that comes out of another one, or out of a list by a number that is calculated.
  load(node, { v: object }, key) {
    if (isScope(object) && !this.#now.name.startsWith('LdaImmutable')) this.#changing.add(`${object.id}.${key.v}`);
    if (isObject(object)) this.#of(object);
    if (isObject(node.v) && !(key.op === 'const' && isScope(object))) this.#hand(node.v);
  }
  enter(passed) {
    for (const node of passed) if (node) this.#hand(node.v);
  }
  call({ args = [], name }) {
    if (!LOOKS.test(name)) for (const node of args) this.#hand(node?.v);
  }
  // { objects: Map number -> the step from which on it is one, places: Set }
  get found() {
    const objects = [...this.#objects].filter(([, { written, handed }]) => handed <= written);
    const places = [...this.#places].filter(([place, times]) => times === 1 && this.#isWrittenOnce(place));
    return {
      objects: new Map(objects.map(([id, { written }]) => [id, written])),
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
