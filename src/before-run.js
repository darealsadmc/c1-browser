// What an interpreter set up before the first instruction of its program ran: which places got something that it
// made itself, and which got what its own code says, so that every other run begins with the same.
import { noteBook } from './node-notes.js';
import { Registers } from './registers.js';
import { CALC, isFixed, Ref } from './shadow.js';

// `[...list]`, `list.slice()`: the list that is copied as it is.
const copiedBy = ({ name, kind, callee, args = [] }) => {
  if (name === 'fresh') return kind === 'list' && args.length === 1 && args[0].op === 'spread' ? args[0].args[0] : null;
  if (callee?.v?.what !== 'native') return null;
  if (/^(slice|concat)$/.test(callee.v.about) && args.length === 1) return args[0];
  return callee.v.about === 'from' && args.length === 2 ? args[1] : null;
};
const isIndex = (key) => typeof key === 'number' || /^\d+$/.test(String(key));

export class BeforeRun {
  #incoming;
  #own = new Set(); // Places of which every write was seen, and that hold nothing that came in
  #fixed = new Set(); // Places with a value that stands in the code
  #ofCode = new Set(); // Places with what the code of the page worked out of its own numbers alone
  #registers = new Registers(false); // The same for the registers of each call
  #asked = noteBook();
  #made = new Set(); // Numbers of the objects that the code made
  #passed = new Map(); // Number of an object that an outermost call got -> the numbers of these calls
  #written = new Set(); // Places that something was put into
  // Numbers of the objects that stand in the code with all that is in them, `{ PC: 4 }`. What is missing in it is too.
  #literals = new Set();
  #maps = new Set(); // Numbers of the maps that nobody used so far
  #frames; // Gives the functions that run now
  // Number of a call -> place in the code -> what decided about a way there: something that came in, or an object. That
  // one can turn out to be the program, so whether it is an input is only asked when the program begins.
  #choosing = new Map();
  #chosen = new Map(); // Place -> the calls of these that ran when it was written to
  #around = []; // Those that the program runs in
  #running = []; // All calls that the program runs in
  #brought = new Map(); // Number of a call that the script itself makes -> what it was made with
  #held = new Map(); // Number of an object -> the numbers of all that ever lay in it, and of its copies
  // Number of an object that stands in a literal, `{ a: [1] }`, or that is a copy -> the number of what it is out of
  #within = new Map();
  #lost = new Set(); // Numbers of the objects that a function of the browser got
  #deciding = new Map(); // Number of a call -> the places in it where an input decided
  /** `incoming`: which values came in, see src/from-input.js. `frames()`: the calls that are running. */
  constructor(incoming, frames) {
    this.#incoming = incoming;
    this.#frames = frames;
  }
  #choosingNow() {
    if (!this.#choosing.size) return [];
    return this.#frames().flatMap(({ id }) => (this.#choosing.has(id) ? [id] : []));
  }
  #isChoosing(calls) {
    return calls.some((id) => this.#deciding.get(id)?.size);
  }
  /** `name`: a register of a function. */
  put({ id, code }, name, node) {
    this.#registers.set(id, name, this.#isOfCode(node));
    this.#gets(`f${code.number}.${name}`, node);
  }
  #gets(place, node) {
    this.#unpacks(node);
    const isGiven = this.#incoming.has(node);
    const choosing = this.#choosingNow();
    if (choosing.length) this.#chosen.set(place, choosing);
    else this.#chosen.delete(place);
    this.#set(this.#own, place, !isGiven);
    this.#set(this.#fixed, place, !isGiven && isFixed(node));
    this.#set(this.#ofCode, place, this.#isOfCode(node));
  }
  // Also what came in in an object, but nothing that a function was called with itself: `run({ size: 7 }, 5)`.
  #isOfCode(node) {
    if (!node || this.#incoming.passed.has(node)) return false;
    if (node.op === 'const') return true;
    if (node.op === 'reg') return this.#registers.get(node.frame, node.name);
    if (node.op === 'cell') return this.#ofCode.has(node.cell) || this.#isInLiteral(node.cell);
    if (!CALC[node.op]) return false;
    if (this.#asked.get(node) === undefined)
      this.#asked.set(
        node,
        node.args.every((x) => this.#isOfCode(x)),
      );
    return this.#asked.get(node);
  }
  #set(places, place, isIn) {
    if (isIn) places.add(place);
    else places.delete(place);
  }
  write(cell, node, object, key) {
    this.#holds(object, node);
    this.#gets(cell, node);
    this.#written.add(cell);
    if (isIndex(key)) this.#fixed.delete(`${object.id}.length`);
  }
  #unpacks(node) {
    if (node?.op === 'cell') this.finds(node.cell, node.v);
  }
  /** What lies in a place. V8 makes the lists in a literal together with it, so nothing tells of them before. */
  finds(place, v) {
    if (!(v instanceof Ref) || this.#made.has(v.id) || this.#lost.has(v.id) || !this.#isInLiteral(place)) return false;
    const holder = place.slice(0, place.indexOf('.'));
    this.#made.add(v.id);
    this.#literals.add(String(v.id));
    this.#within.set(String(v.id), holder);
    this.#held.set(holder, new Set(this.#held.get(holder)).add(String(v.id)));
    return true;
  }
  #copies(from, to) {
    for (const places of [this.#own, this.#fixed, this.#ofCode, this.#written])
      for (const place of [...places])
        if (place.startsWith(`${from.id}.`)) places.add(`${to.id}${place.slice(place.indexOf('.'))}`);
    if (this.#literals.has(String(from.id))) this.#literals.add(String(to.id));
    this.#made.add(to.id);
    this.#within.set(String(to.id), String(from.id));
    this.#holds(from, { v: to });
  }
  #holds(holder, node) {
    if (!(node?.v instanceof Ref) || !(holder instanceof Ref)) return;
    const id = String(holder.id);
    if (!this.#held.has(id)) this.#held.set(id, new Set());
    this.#held.get(id).add(String(node.v.id));
  }
  /** A new list is empty, and what a function of the browser gets can hold anything afterwards. */
  call(node) {
    const { name, kind, v, length, receiver, isLiteral, args = [] } = node;
    const isNew = /^(fresh|new)$/.test(name) && v instanceof Ref;
    if (isNew) this.#made.add(v.id);
    for (const one of [receiver, ...args]) this.#holds(v, one);
    if (isNew && (isLiteral || kind === 'filled object' || (kind === 'array' && length)))
      this.#literals.add(String(v.id));
    if (isNew && v.what === 'Array') {
      this.#set(this.#own, `${v.id}.length`, !this.#incoming.has(node));
      this.#set(this.#fixed, `${v.id}.length`, kind === 'array' && !length);
      this.#set(this.#ofCode, `${v.id}.length`, !this.#incoming.has(node));
    }
    if (name === 'new' && /^(Weak)?Map$/.test(node.callee?.v?.about) && !args.length) this.#maps.add(String(v?.id));
    if (node.callee?.v?.what === 'function') return; // What it writes is seen
    const copied = copiedBy(node);
    for (const one of [receiver, copied, ...args]) this.#unpacks(one);
    if (copied?.v?.what === 'Array' && v?.what === 'Array') this.#copies(copied.v, v);
    else this.#loses([receiver, ...args]);
  }
  #loses(nodes) {
    for (const { id } of nodes.map((x) => x?.v).filter((x) => x instanceof Ref)) {
      this.#lost.add(id);
      this.#maps.delete(String(id));
      this.#literals.delete(String(id));
      for (const places of [this.#own, this.#fixed, this.#ofCode])
        for (const place of places) if (place.startsWith(`${id}.`)) places.delete(place);
    }
  }
  /** A function begins. One that was called with `new` got an object that nobody has yet. */
  enter(frame, caller, passed) {
    passed.forEach((node, n) => {
      if (!n || !node) return;
      this.put(frame, `a${n - 1}`, node);
      if (node.v instanceof Ref && this.#incoming.passed.has(node)) this.#hands(node.v.id, frame.id);
    });
    // `exec(0)` in a method that got nothing says nothing of an input.
    if (!caller || (this.#frames()[0] === caller && !caller.code.start))
      this.#brought.set(frame.id, frame.given?.slice(1) ?? []);
    const self = frame.given?.[0];
    const isBuilt = caller?.call?.name === 'new' && caller.call.callee.v?.what === 'function';
    if (isBuilt && self instanceof Ref) this.#made.add(self.id);
  }
  /** `isOver`: the program runs already. What it goes on with for each instruction set up nothing before the first. */
  branch(node, { id }, { offset }, isOver) {
    if (isOver) return this.#deciding.get(id)?.delete(offset);
    const source = this.#incoming.sourceOf(node);
    if (!source || this.#isOfCode(node)) return;
    if (!this.#choosing.has(id)) this.#choosing.set(id, new Map());
    const ways = this.#choosing.get(id);
    if (!ways.has(offset)) ways.set(offset, new Set());
    ways.get(offset).add(source);
  }
  /** The program begins now. */
  end() {
    this.#around = this.#choosingNow();
    this.#running = this.#frames().map(({ id }) => id);
    for (const [id, ways] of this.#choosing) {
      const isInput = ([, sources]) => [...sources].some((source) => this.#incoming.isIn(source));
      this.#deciding.set(id, new Set([...ways].filter(isInput).map(([offset]) => offset)));
    }
  }
  /** Whether the interpreter itself put there what is in a place, and made it of nothing that came in. */
  isOwn(place) {
    return this.#own.has(place) || this.#isInLiteral(place);
  }
  #isInLiteral(place) {
    if (typeof place !== 'string') return false;
    return !this.#written.has(place) && this.#literals.has(place.slice(0, place.indexOf('.')));
  }
  /** Whether a number was worked out by the code of the page alone, also if it came in. */
  isOfCode(place) {
    return this.#ofCode.has(place);
  }
  #hands(object, call) {
    const id = String(object);
    if (!this.#passed.has(id)) this.#passed.set(id, new Set());
    this.#passed.get(id).add(call);
  }
  // An object, and all that it stands in or is a copy of
  #outOf(id) {
    const all = [];
    for (let one = String(id); one !== undefined; one = this.#within.get(one)) all.push(one);
    return all;
  }
  /** Whether an input found an object among others, `tables[n]`, or what it is out of. `picked`: numbers of those. */
  isPicked({ id }, picked) {
    return this.#outOf(id).some((one) => picked.has(Number(one)));
  }
  /**
   * What the interpreter was called with: `true` for an object that a call got in which the program runs, `early` if
   * all of them were over before, such as `new VM(code, constants)`.
   */
  isPassed({ id }) {
    const calls = this.#outOf(id).flatMap((one) => [...(this.#passed.get(one) ?? [])]);
    return calls.length > 0 && (this.#running.some((call) => calls.includes(call)) || 'early');
  }
  /**
   * Whether an object is one that the interpreter was made with, while the call that runs the program got something
   * else, `new VM(code, ['a', 'b']).run(5)`. What that call can reach is what it works on:
   * in `start(new VM(code, ['a', 'b']))` the list stays an input, because it is one in `start(new VM(code, [4, 8]))`.
   */
  isSetUpWith({ id }) {
    const brought = this.#running.flatMap((call) => this.#brought.get(call) ?? []).filter((v) => v !== undefined);
    const reached = new Set(brought.map((v) => (v instanceof Ref ? String(v.id) : undefined)));
    for (const one of reached) for (const inner of this.#held.get(one) ?? []) reached.add(inner);
    return brought.length > 0 && !reached.has(String(id));
  }
  /** Whether the code of the interpreter made an object, so that nobody who called it can have it. */
  isMade(object) {
    return this.#made.has(object.id);
  }
  isEmptyMap(id) {
    return this.#maps.has(String(id));
  }
  /** Whether the code says what is in a place: a value of its own stands there. */
  isSaid(place) {
    return this.#fixed.has(place) || this.#isInLiteral(place);
  }
  /** Whether it looks as if an input decided what is there: it was put there on a way that one chose. */
  isChosen(place) {
    return this.#isChoosing([...this.#around, ...(this.#chosen.get(place) ?? [])]);
  }
  /** Whether it is that in every run. An input that decided about a way can have decided what was written on it. */
  isFixed(place) {
    // What the code read at a place that it counted itself, `C[p++]`, is as certain as a value that stands there.
    const isCertain = this.isSaid(place) || (this.#own.has(place) && this.#ofCode.has(place));
    return isCertain && ![...this.#deciding.values()].some((ways) => ways.size);
  }
}
