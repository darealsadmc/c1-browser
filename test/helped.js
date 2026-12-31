// The helpers of src/lift.js for test/core-walk.js: what they say to everything that a walk hears, as
// core/src/walk/helped.rs asks those of the core. Which object is the program and what was never written, numbers
// decide here.
import { countedFrom } from '../src/counted-from.js';
import { CopiedLists } from '../src/copied-lists.js';
import { FromInput } from '../src/from-input.js';
import { ViewsOfBytes } from '../src/link-bytes.js';
import { ListEnds } from '../src/list-ends.js';
import { changerOf } from '../src/moved-handlers.js';
import { PossibleFlows } from '../src/possible-flows.js';
import { Ref } from '../src/shadow.js';
import { UnprovenNumbers } from '../src/unproven-numbers.js';

const OUTSIDE = 2; // Functions in one another until the VM would run
const isProgram = (object) =>
  typeof object === 'string'
    ? object.length % 5 === 1
    : object instanceof Ref && Number.isInteger(object.id) && object.id % 7 === 3;
// One number for a text
const ofUnits = (text) =>
  [...Array(text.length).keys()].reduce((h, n) => (Math.imul(h, 31) + text.charCodeAt(n)) >>> 0, 7);
const isUnwritten = (_, key) => typeof key === 'number' && key % 3 === 1;

/** Each answer is { nodes, values, numbers }. `shadow`: the walk that is heard. */
export class Helped {
  #unproven = new UnprovenNumbers(isProgram);
  #input = new FromInput(isProgram);
  #flows = [true, false].map((isCount) => new PossibleFlows(isProgram, { isCount, isUnwritten }));
  // These two begin anew with each round of a loop, as they do with each stretch in the lift.
  #ends = new ListEnds();
  #calls = [];
  #copied = new CopiedLists();
  #views = new ViewsOfBytes();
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
  load(node, object, key) {
    this.#unproven.read(node);
    const said = this.#about(node);
    for (const isHere of [false, true]) {
      const counted = countedFrom(key, { isHere });
      said.nodes.push(counted.node);
      said.numbers.push(counted.by);
    }
    if (!(object.v instanceof Ref)) return said;
    if (key.v === 'length') said.numbers.push(this.#ends.isFixed(object.v, node.v, this.#calls) ? 1 : 0);
    else {
      const length = this.#ends.cutTo(object.v, key);
      if (length) said.nodes.push(length);
    }
    const site = this.#copied.siteOf(object.v.id);
    said.numbers.push(site === undefined ? 0 : ofUnits(site));
    return said;
  }
  write(cell, node, object, key) {
    this.#unproven.write(cell, node, object, key, this.#isOutside());
    this.#input.write(cell, node, object, this.#isOutside());
    for (const flow of this.#flows) flow.write(node, object, key);
    const said = this.#about(node);
    this.#copied.write(object, key, node, this.#shadow.frames.at(-1)?.last?.name);
    if (!cell || object.v.what !== 'Array') return said;
    if (typeof key.v === 'number') this.#ends.put(object.v, cell, key, this.#shadow.lengthOf(object.v));
    else if (key.v === 'length') said.places = this.#ends.cut(object.v, node, this.#calls);
    return said;
  }
  head() {
    this.#ends = new ListEnds();
    this.#calls = [];
  }
  numbered(was, v) {
    this.#ends.numbered(was, v);
  }
  // Who shows the same bytes now, and of whom nothing is certain any more
  #beside(v, lost) {
    return { values: [...this.#views.others(v), ...lost], numbers: [lost.length] };
  }
  view(v, buffer, start, about) {
    return this.#beside(v, this.#views.made(v, buffer, start, about));
  }
  bufferOf(view, buffer) {
    return this.#beside(buffer, this.#views.behind(view, buffer));
  }
  part(from, first, v) {
    return this.#beside(v, this.#views.part(from, first, v));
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
  call(node, f) {
    this.#unproven.call(node, () => []);
    this.#copied.call(node, f);
    const { name, kind, args, v, length, pure } = node;
    if (name === 'fresh' && kind === 'array' && !args.length && v instanceof Ref) this.#ends.made(v, length);
    if (!pure) this.#calls.push(node);
    const changer = changerOf(node, { has: (id) => Number.isInteger(id) && id % 3 === 1 });
    return { numbers: [ofUnits(changer ?? '')] };
  }
  surprise(object, key) {
    this.#unproven.spoil(object.v, key.v);
    this.#ends.lose(object.v);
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
