// The helpers of src/lift.js for test/core-walk.js: what they say to everything that a walk hears, as
// core/src/walk/helped.rs asks those of the core. Which object is the program and what was never written, numbers
// decide here.
import { countedFrom } from '../src/counted-from.js';
import { FromInput } from '../src/from-input.js';
import { PossibleFlows } from '../src/possible-flows.js';
import { Ref } from '../src/shadow.js';
import { UnprovenNumbers } from '../src/unproven-numbers.js';

const OUTSIDE = 2; // Functions in one another until the VM would run
const isProgram = (object) =>
  typeof object === 'string'
    ? object.length % 5 === 1
    : object instanceof Ref && Number.isInteger(object.id) && object.id % 7 === 3;
const isUnwritten = (_, key) => typeof key === 'number' && key % 3 === 1;

/** Each answer is { nodes, values, numbers }. `shadow`: the walk that is heard. */
export class Helped {
  #unproven = new UnprovenNumbers(isProgram);
  #input = new FromInput(isProgram);
  #flows = [true, false].map((isCount) => new PossibleFlows(isProgram, { isCount, isUnwritten }));
  #shadow;
  constructor(shadow) {
    this.#shadow = shadow;
  }
  #isOutside(more = 0) {
    return this.#shadow.frames.length <= OUTSIDE + more;
  }
  #about(node) {
    // A place that was never put is proven to be a number, or not: nothing else says it.
    const isProven = !this.#unproven.isOpen(node);
    const source = this.#input.sourceOf(node);
    const isRef = source instanceof Ref;
    const has = (this.#input.has(node) ? 1 : 0) + (this.#input.passed.has(node) ? 2 : 0);
    return {
      nodes: [],
      values: isRef ? [source] : [],
      numbers: [isProven ? 1 : 0, ...(isRef ? [] : [source ? 1 : 0]), has],
    };
  }
  load(node, key) {
    this.#unproven.read(node);
    const said = this.#about(node);
    for (const isHere of [false, true]) {
      const counted = countedFrom(key, { isHere });
      said.nodes.push(counted.node);
      said.numbers.push(counted.by);
    }
    return said;
  }
  write(cell, node, object, key) {
    this.#unproven.write(cell, node, object, key, this.#isOutside());
    this.#input.write(cell, node, object, this.#isOutside());
    for (const flow of this.#flows) flow.write(node, object, key);
    return this.#about(node);
  }
  put(f, name, node) {
    this.#unproven.put(f, name, node);
    this.#input.put(f, name, node);
    for (const flow of this.#flows) flow.put(f, name, node);
    return this.#about(node);
  }
  folded(node, a, b) {
    this.#input.folded(node, a, b);
    return this.#about(node);
  }
  enter(f, caller, passed) {
    this.#unproven.enter(f, passed, this.#isOutside(1));
    this.#input.enter(f, caller, passed, this.#isOutside(1));
    for (const flow of this.#flows) flow.enter(f, passed, this.#isOutside(1));
  }
  call(node) {
    this.#unproven.call(node, () => []);
  }
  surprise(object, key) {
    this.#unproven.spoil(object.v, key.v);
  }
  lost() {
    this.#unproven.forget();
  }
  /** `site`: the function and the place in it */
  asks(site, node) {
    for (const flow of this.#flows) flow.asks(site.join(), [node]);
  }
  /** At the end: the places in the code that something from outside could reach */
  ends() {
    const sites = this.#flows.flatMap((flow) => [...flow.reached(), '0,0']);
    return { nodes: [], values: [], numbers: sites.flatMap((site) => site.split(',').map(Number)) };
  }
}
