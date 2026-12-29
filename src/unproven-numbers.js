// Which numbers of an interpreter are proven to be numbers, and not only this time. `k++` makes a number of a text, so
// for a variable that got an input it is `+k + 1`, and `k + 1` only where nothing else than numbers can get into it.
//
// Proven are constants of the code, what a calculation gives, and the numbers of the program, and each place that got
// one of them. What a function was called with before the VM began is not, and neither is what lies in memory and
// nobody wrote while it was recorded.
import { noteBook } from './node-notes.js';
import { Registers } from './registers.js';
import { isNumeric, Ref } from './shadow.js';

const PASSED = 'passed'; // In an object that came in, and not changed since

export class UnprovenNumbers {
  // Whether what was put into a place last is proven, or PASSED
  #registers = new Registers(false);
  #cells = new Map();
  #within = new Map(); // Number of an object -> place -> what was put there before the VM ran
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
    const known = this.#cells.get(node.cell);
    if (typeof known === 'boolean') return known;
    return node.as === 'char' || this.#isProgram(node.args[0].v, node);
  }
  // A sum can be the last one of a very long row, so what was found out about a part of it is kept.
  #ofSum(node) {
    const isProven = node.args.every((a) => this.#has(a));
    this.#known.set(node, isProven);
    return isProven;
  }
  put(frame, name, node) {
    this.#registers.set(frame.id, name, this.#has(node));
  }
  /** The same for an entry of an object. `isOutside`: the VM did not run yet. */
  write(cell, node, { v: object }, isOutside) {
    this.#cells.set(cell, this.#has(node));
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
  counts(node, site, variable) {
    if (this.#has(node)) return;
    if (!this.sites.has(site)) this.sites.set(site, new Map());
    this.sites.get(site).set(variable, node);
  }
}
