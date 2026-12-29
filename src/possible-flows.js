// What could have got where in a VM of which only some instructions were read. What the first walk finds out about a
// place, whether a counter can hold a text (src/unproven-numbers.js) and whether an input reaches the program
// (src/from-input.js), depends on the order of all instructions. Every way is read, but not every order.
//
// So each write counts for all times: whatever was put into a place once can be in it whenever it is read. All objects
// are one place, and so is the same slot of all scopes, because one way works on other objects each time. If no chain
// of such writes leads from an input to a place, no order of the instructions does. If one does, nobody knows.
import { isNumeric, Ref } from './shadow.js';

const FROM_OUTSIDE = 'outside';
const OBJECTS = 'objects';
const isScope = (v) => v instanceof Ref && v.what === 'scope';

export class PossibleFlows {
  #into = new Map(); // Place -> the places from which something was put into it
  #asked = new Map(); // Place in the code -> the places that it depends on
  #isProgram;
  #isUnwritten;
  /**
   * `isProgram(object, node)` says whether the VM reads its program there, `isUnwritten(object, key)` whether a place
   * was read before anybody wrote it. `isCount`: only numbers are followed.
   */
  constructor(isProgram, { isCount, isUnwritten }) {
    this.#isProgram = isProgram;
    this.#isUnwritten = isUnwritten;
    this.isCount = isCount;
  }
  // The places that a value was made of.
  #sources(node, all = new Set(), seen = new Set()) {
    if (!node || seen.has(node)) return all;
    seen.add(node);
    if (node.op === 'const') return all;
    if (node.op === 'reg') return all.add(`f${node.code}.${node.name}`);
    if (node.op === 'cell') {
      const [object, key] = node.args;
      if (this.#isProgram(object.v, node)) return this.isCount ? all : this.#sources(key, all, seen);
      if (this.isCount && node.as === 'char') return all;
      all.add(isScope(object.v) ? `scope.${String(key.v)}` : OBJECTS);
      if (this.#isUnwritten(object.v?.id, key.v)) all.add(FROM_OUTSIDE);
      if (!this.isCount) for (const part of node.args) this.#sources(part, all, seen);
      return all;
    }
    if (this.isCount && node.op !== '+' && isNumeric(node)) return all;
    if (node.op === 'given' || node.op === 'call' || (this.isCount && node.op !== '+')) all.add(FROM_OUTSIDE);
    for (const part of node.args) this.#sources(part, all, seen);
    return all;
  }
  #flows(to, node) {
    if (this.isCount && typeof node.v !== 'number') return;
    if (!this.#into.has(to)) this.#into.set(to, new Set());
    for (const from of this.#sources(node)) this.#into.get(to).add(from);
  }
  put({ code }, name, node) {
    this.#flows(`f${code.number}.${name}`, node);
  }
  write(node, { v: object }, { v: key }) {
    this.#flows(isScope(object) ? `scope.${String(key)}` : OBJECTS, node);
  }
  /** A function begins. `isOutside`: the VM did not run yet, so what it gets came in. */
  enter({ code }, passed, isOutside) {
    for (const [n, node] of passed.entries()) {
      if (!node || !n) continue;
      this.put({ code }, `a${n - 1}`, node);
      if (isOutside) this.#into.set(`f${code.number}.a${n - 1}`, new Set([FROM_OUTSIDE]));
    }
  }
  /** What a place in the code does depends on these values. */
  asks(site, nodes) {
    if (!this.#asked.has(site)) this.#asked.set(site, new Set());
    for (const node of nodes) this.#sources(node, this.#asked.get(site));
  }
  /** The places in the code that something from outside could reach. A place that nobody was seen writing counts. */
  reached() {
    const open = new Set([FROM_OUTSIDE]);
    for (const from of [...this.#into.values(), ...this.#asked.values()].flatMap((all) => [...all]))
      if (!this.#into.has(from)) open.add(from);
    for (let size = -1; size !== open.size;) {
      size = open.size;
      for (const [to, all] of this.#into) if ([...all].some((from) => open.has(from))) open.add(to);
    }
    return [...this.#asked].filter(([, all]) => [...all].some((from) => open.has(from))).map(([site]) => site);
  }
}
