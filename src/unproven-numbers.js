// Which numbers of an interpreter are proven to be numbers, and not only this time. `k++` makes a number of a text, so
// for a variable that got an input it is `+k + 1`, and `k + 1` only where nothing else than numbers can get into it.
//
// Proven are constants of the code, what a calculation gives, and the numbers of the program, and each place that got
// one of them. What a function was called with before the VM began is not, and neither is what lies in memory and
// nobody wrote while it was recorded.
//
// An object that a built-in function got is not followed any more, unless this function is known to leave it as it is:
// it can move the entries of a list, or keep the object and change it later. Nor is one in which V8 found something
// else than what was written there last. Nothing in such an object is proven from then on, except for the program.
import { noteBook } from './node-notes.js';
import { Registers } from './registers.js';
import { isNumeric, Ref } from './shadow.js';

// They change nothing that they are given and keep nothing of it, except for what they hand to a function of the
// script.
const LEAVES = new Set(
  [
    'at charAt charCodeAt codePointAt concat endsWith includes indexOf join lastIndexOf localeCompare match padEnd',
    'padStart repeat replace replaceAll search slice split startsWith substr substring toLowerCase toString',
    'toUpperCase trim valueOf fromCharCode fromCodePoint String Number Boolean BigInt Symbol parseInt parseFloat',
    'isNaN isFinite isInteger isSafeInteger abs ceil clz32 cos floor imul log log2 max min pow round sign sin sqrt',
    'trunc fround every filter find findIndex findLast findLastIndex flat forEach map reduce reduceRight some',
    'entries keys values from of isArray has hasOwn hasOwnProperty get getPrototypeOf getOwnPropertyNames',
    'getOwnPropertyDescriptor stringify parse freeze seal preventExtensions isFrozen now random warn error',
  ].flatMap((names) => names.split(' ')),
);
const PASSES = /^(apply|call|construct)$/;
const isNative = (v) => v instanceof Ref && v.what === 'native';
// One of the script, also with its first arguments bound: `script:start` says where it stands.
const isFunction = (v) => v instanceof Ref && (v.what === 'function' || (v.what === 'bound' && v.about.includes(':')));
const PASSED = 'passed'; // In an object that came in, and not changed since

export class UnprovenNumbers {
  // Whether what was put into a place last is proven, or PASSED
  #registers = new Registers(false);
  #cells = new Map();
  #within = new Map(); // Number of an object -> place -> what was put there before the VM ran
  #spoiled = new Set(); // Numbers of objects that something changed, or can change, that is not followed
  #globals = new Set(); // Names of variables of the page
  #known = noteBook(); // Of a sum whether it is proven, and false of values from outside
  #isProgram;
  /** Place in the code that counts up something unproven -> name of a variable -> a node of it. */
  sites = new Map();
  /** `isProgram(object, node)` says whether the VM reads its program there, `node` is this read. */
  constructor(isProgram) {
    this.#isProgram = isProgram;
  }
  #has(node) {
    if (typeof node.v !== 'number') return false;
    const noted = this.#known.get(node);
    if (noted !== undefined) return noted;
    if (node.op === '+') return this.#ofSum(node);
    if (isNumeric(node)) return true;
    if (node.op === 'reg') return this.#registers.get(node.frame, node.name);
    if (node.op !== 'cell') return false;
    const object = node.args[0].v;
    if (object.what === 'typed') return true; // Or undefined behind its end, which makes the same of the sum
    const known = this.#spoiled.has(object.id) ? undefined : this.#cells.get(node.cell);
    if (typeof known === 'boolean') return known;
    return node.as === 'char' || this.#isProgram(node.args[0].v, node);
  }
  /** Whether a value can be something else than a number. */
  isOpen(node) {
    return !this.#has(node);
  }
  // A sum can be the last one of a very long row, so what was found out about a part of it is kept.
  #ofSum(node) {
    const isProven = node.args.every((a) => this.#has(a));
    this.#known.set(node, isProven);
    return isProven;
  }
  /**
   * What was read from an entry. The entry can hold something else when this value is used: two that change places.
   * Only
   * what is not proven is kept, so a value that gets proven later counts as unproven, and never the other way round.
   */
  read(node) {
    if (node.op === 'cell' && typeof node.v === 'number' && !this.#has(node)) this.#known.set(node, false);
  }
  put(frame, name, node) {
    this.#registers.set(frame.id, name, this.#has(node));
  }
  /** The same for an entry of an object. `isOutside`: the VM did not run yet. */
  write(cell, node, { v: object }, { v: key }, isOutside) {
    this.#cells.set(cell, this.#has(node));
    if (object.id === 'global') this.#globals.add(key);
    // It can be the object that has the variables of the page as its fields: `window.count = x`.
    else if (typeof key === 'string' && this.#globals.has(key)) this.#cells.set(`global.${key}`, false);
    if (!isOutside || !(object instanceof Ref) || object.what === 'scope') return;
    if (!this.#within.has(object.id)) this.#within.set(object.id, new Map());
    this.#within.get(object.id).set(cell, node.v);
  }
  // What is in it came in too, and what is in that.
  #pass(object, seen = new Set()) {
    if (!(object instanceof Ref) || seen.has(object.id)) return;
    seen.add(object.id);
    for (const [place, v] of this.#within.get(object.id) ?? []) {
      this.#cells.set(place, PASSED);
      this.#pass(v, seen);
    }
  }
  enter(frame, passed, isOutside) {
    passed.forEach((node, n) => {
      if (!node || !n) return;
      if (isOutside) this.#known.set(node, false);
      if (isOutside) this.#pass(node.v);
      this.put(frame, `a${n - 1}`, node);
    });
  }
  /** Something changed this object that is not followed, or can do so from now on. `key`: the place that shows it. */
  spoil(object, key) {
    if (!(object instanceof Ref) || object.id === undefined) return;
    if (object.id === 'global') this.#cells.set(`global.${key}`, false);
    else this.#spoiled.add(object.id);
  }
  /** Something was written into one of the places, and nobody knows into which one. */
  forget() {
    this.#cells.clear();
  }
  /** After a call: `entriesOf(list)` gives the nodes in a list of arguments. */
  call({ callee, receiver, args = [], name }, entriesOf) {
    if (!callee) return;
    let [does, given] = [callee.v, receiver ? [receiver, ...args.filter((a) => a !== receiver)] : args];
    for (let n = 0; n < 3 && isNative(does) && PASSES.test(does.about); n++) {
      // `f.call(self, ...)`, `f.apply(self, list)`, `Reflect.apply(f, self, list)`
      if (!isNative(given[0]?.v) && !isFunction(given[0]?.v)) given = given.slice(1);
      const isList = does.about !== 'call';
      does = given[0]?.v;
      given = given.slice(1);
      if (isList) given = [...given, ...entriesOf(given.at(-1))];
    }
    if (isFunction(does)) return; // What a function of the script does is seen
    const [first, ...others] = given.map((node) => node?.v);
    const callsNative = others.some(isNative); // `[1].forEach([].reverse, list)`
    if (name !== 'new' && isNative(does) && !callsNative) {
      if (LEAVES.has(does.about) || (does.about === 'bind' && isFunction(first))) return;
      if (/^(set|add)$/.test(does.about) && first?.collection) return;
    }
    for (const node of callsNative ? [...given, ...given.flatMap(entriesOf)] : given) this.spoil(node?.v);
  }
  counts(node, site, variable) {
    if (this.#has(node)) return;
    if (!this.sites.has(site)) this.sites.set(site, new Map());
    this.sites.get(site).set(variable, node);
  }
}
