// Which values of an interpreter came in, or were made of something that came in: what a function was called with
// before the VM began, everything in such an object, what is calculated from it, and what is found with it. The program
// of the VM can come in the same way and does not count. What an input only decides, by a branch, is not followed.
import { Ref } from './shadow.js';

const PASSED = 'passed'; // In an object that came in, and not changed since
const placeOf = ({ frame, name }) => `${frame}.${name}`;

export class FromInput {
  #places = new Map(); // Place -> whether what was put there last came in, or PASSED
  #within = new Map(); // Number of an object -> place -> what was put there before the VM ran
  #known = new WeakMap(); // Node -> the answer for it
  #isProgram;
  /** Places in the code that write something that came in into the program. */
  sites = new Set();
  /** `isProgram(object)` says whether the VM reads its program there. */
  constructor(isProgram) {
    this.#isProgram = isProgram;
  }
  has(node) {
    if (!node || node.op === 'const') return false;
    if (node.op === 'reg') return !!this.#places.get(placeOf(node));
    if (!this.#known.has(node)) this.#known.set(node, this.#find(node));
    return this.#known.get(node);
  }
  #find(node) {
    if (node.op !== 'cell') return node.args.some((a) => this.has(a));
    const [object, key] = node.args;
    if (this.has(key)) return true;
    if (this.#isProgram(object.v)) return false;
    return !!(this.#places.get(node.cell) ?? this.has(object));
  }
  put(place, node) {
    this.#places.set(place, this.has(node));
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
      this.#places.set(place, PASSED);
      this.#pass(v, seen);
    }
  }
  enter(frame, passed, isOutside) {
    passed.forEach((node, n) => {
      if (!node || !n) return;
      this.#places.set(`${frame.id}.a${n - 1}`, isOutside || this.has(node));
      if (isOutside) this.#pass(node.v);
    });
  }
}
