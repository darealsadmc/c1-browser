// Which numbers of an interpreter are proven to be numbers, and not only this time. `k++` makes a number of a text, so
// for a variable that got an input it is `+k + 1`, and `k + 1` only where nothing else than numbers can get into it.
//
// Proven are constants of the code, what a calculation gives, and the numbers of the program, and each place that got
// one of them. What a function was called with before the VM began is not, and neither is what lies in memory and
// nobody wrote while it was recorded.
import { isNumeric, Ref } from './shadow.js';

const PASSED = 'passed'; // In an object that came in, and not changed since

const placeOf = ({ op, frame, name, cell }) => (op === 'reg' ? `${frame}.${name}` : cell);

export class UnprovenNumbers {
  #isProven = new Map(); // Place -> whether what was put there last is proven, or PASSED
  #within = new Map(); // Number of an object -> place -> what was put there before the VM ran
  #sums = new WeakMap();
  #passed = new WeakSet(); // Values from outside
  #isProgram;
  /** Place in the code that counts up something unproven -> name of a variable -> a node of it. */
  sites = new Map();
  /** `isProgram(object, node)` says whether the VM reads its program there, `node` is this read. */
  constructor(isProgram) {
    this.#isProgram = isProgram;
  }
  #has(node) {
    if (this.#passed.has(node)) return false;
    if (typeof node.v !== 'number') return false;
    if (node.op === '+') return this.#ofSum(node);
    if (isNumeric(node)) return true;
    const known = this.#isProven.get(placeOf(node));
    if (typeof known === 'boolean') return known;
    return node.op === 'cell' && (node.as === 'char' || this.#isProgram(node.args[0].v, node));
  }
  // A sum can be the last one of a very long row, so what was found out about a part of it is kept.
  #ofSum(node) {
    if (!this.#sums.has(node))
      this.#sums.set(
        node,
        node.args.every((a) => this.#has(a)),
      );
    return this.#sums.get(node);
  }
  put(place, node) {
    this.#isProven.set(place, this.#has(node));
  }
  /** The same for an entry of an object. `isOutside`: the VM did not run yet. */
  write(place, node, { v: object }, isOutside) {
    this.put(place, node);
    if (!isOutside || !(object instanceof Ref) || object.what === 'scope') return;
    if (!this.#within.has(object.id)) this.#within.set(object.id, new Map());
    this.#within.get(object.id).set(place, node.v);
  }
  // What is in it came in too, and what is in that.
  #pass(object, seen = new Set()) {
    if (!(object instanceof Ref) || seen.has(object.id)) return;
    seen.add(object.id);
    for (const [place, v] of this.#within.get(object.id) ?? []) {
      this.#isProven.set(place, PASSED);
      this.#pass(v, seen);
    }
  }
  enter(frame, passed, isOutside) {
    passed.forEach((node, n) => {
      if (!node || !n) return;
      if (isOutside) this.#passed.add(node);
      if (isOutside) this.#pass(node.v);
      this.put(`${frame.id}.a${n - 1}`, node);
    });
  }
  counts(node, site, variable) {
    if (this.#has(node)) return;
    if (!this.sites.has(site)) this.sites.set(site, new Map());
    this.sites.get(site).set(variable, node);
  }
}
