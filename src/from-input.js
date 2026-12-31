// Which values of an interpreter came in, or were made of something that came in: what a function was called with
// before the VM began, everything in such an object, what is calculated from it, and what is found with it. The program
// of the VM can come in the same way and does not count. What an input only decides, by a branch, is not followed.
import { isStandardObject } from './given-values.js';
import { isOfLanguage } from './language-functions.js';
import { noteBook } from './node-notes.js';
import { Registers } from './registers.js';
import { Ref } from './shadow.js';

// What a function that is not of the language said: the next time it may say something else, such as Date.now().
const isAnswer = ({ op, pure, callee, v }) =>
  op === 'call' && !pure && callee?.v?.what === 'native' && !(v instanceof Ref) && !isOfLanguage(callee.v.about);

export class FromInput {
  // Where from what was put into a place last came in: `true`, or false if it did not, or the object that it was read
  // out of. That one can be the program: the first number of it is read before the VM is known to run.
  #registers = new Registers(false);
  #cells = new Map();
  #within = new Map(); // Number of an object -> place -> what was put there before the VM ran
  #known = noteBook(); // Of a node, the answer for it: `true` for values with which the outermost call was made
  #inside = new WeakSet(); // Runs of functions that got arguments, or that run inside of one that did
  #isProgram;
  /**
   * Places in the code that write something that came in into the program, name a handler with it,
   * or make code of it.
   */
  sites = new Set();
  /** The values that the outermost call was made with. */
  passed = new WeakSet();
  /** `isProgram(object, node)` says whether the VM reads its program there, `node` is this read. */
  constructor(isProgram) {
    this.#isProgram = isProgram;
  }
  has(node) {
    return this.isIn(this.sourceOf(node));
  }
  /** Whether what sourceOf() gave is something that came in. */
  isIn(source) {
    return source instanceof Ref ? !this.#isProgram(source) : source;
  }
  /** `true`, false, or the object that it was read out of, which may turn out to be the program. */
  sourceOf(node) {
    if (!node) return false;
    const known = this.#known.get(node);
    if (known !== undefined) return known;
    if (node.op === 'given') return true; // Nobody knows where it comes from
    if (node.op === 'const') return false;
    if (node.op === 'reg') return this.#registers.get(node.frame, node.name);
    const source = this.#find(node);
    this.#known.set(node, source);
    return source;
  }
  #find(node) {
    if (node.op !== 'cell') return isAnswer(node) || this.#ofAll(node.args);
    const [object, key] = node.args;
    const byKey = this.sourceOf(key);
    if (this.#isProgram(object.v, node)) return byKey;
    if (this.isIn(byKey)) return true;
    const held = this.#cells.get(node.cell) ?? this.sourceOf(object);
    if (!this.isIn(held)) return false;
    const isList = object.v instanceof Ref && object.v.what !== 'scope';
    return isList && !(held instanceof Ref) ? object.v : held;
  }
  #ofAll(nodes) {
    let all = false;
    for (const node of nodes) {
      const source = this.sourceOf(node);
      if (!this.isIn(source)) continue;
      if (source === true || (all && all !== source)) return true;
      all = source;
    }
    return all;
  }
  /** Two constants were calculated with, `f(7)` and in it `n * 2`: what comes out is no constant if one came in. */
  folded(node, a, b) {
    if (this.has(a) || this.has(b)) this.#known.set(node, true);
    if (this.passed.has(a) || this.passed.has(b)) this.passed.add(node);
  }
  put(frame, name, node) {
    this.#registers.set(frame.id, name, this.sourceOf(node));
  }
  /** The same for an entry of an object. `isOutside`: the VM did not run yet. */
  write(cell, node, { v: object }, isOutside) {
    this.#cells.set(cell, this.sourceOf(node));
    if (!isOutside || !(object instanceof Ref) || object.what === 'scope') return;
    if (!this.#within.has(object.id)) this.#within.set(object.id, new Map());
    this.#within.get(object.id).set(cell, node.v);
  }
  // What is in it came in too, and what is in that.
  #pass(object, seen = new Set()) {
    if (!(object instanceof Ref) || seen.has(object.id)) return;
    seen.add(object.id);
    for (const [place, v] of this.#within.get(object.id) ?? []) {
      this.#cells.set(place, true);
      this.#pass(v, seen);
    }
  }
  /**
   * A function of the script begins. `isOutside`: the VM did not run yet. What the outermost call with arguments got
   * came in. A call inside of it is work of the interpreter, which hands its own memory around the same way: there each
   * value is what it was.
   */
  enter(frame, caller, passed, isOutside) {
    const isInside = this.#inside.has(caller);
    if (isInside || passed.some((node, n) => n && node && !isStandardObject(node))) this.#inside.add(frame);
    const isGiven = isOutside && !isInside;
    passed.forEach((node, n) => {
      if (!node || !n) return;
      this.#registers.set(frame.id, `a${n - 1}`, isGiven || this.sourceOf(node));
      if (!isGiven) return;
      this.#known.set(node, true);
      this.passed.add(node);
      this.#pass(node.v);
    });
  }
}
