// What an interpreter set up before the first instruction of its program ran: which places got something that it
// made itself, and which got what its own code says, so that every other run begins with the same.
import { noteBook } from './node-notes.js';
import { Registers } from './registers.js';
import { CALC, isFixed, Ref } from './shadow.js';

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
    this.#gets(cell, node);
    this.#written.add(cell);
    if (isIndex(key)) this.#fixed.delete(`${object.id}.length`);
  }
  /** A new list is empty, and what a function of the browser gets can hold anything afterwards. */
  call(node) {
    const { name, kind, v, length, receiver, isLiteral, args = [] } = node;
    const isNew = /^(fresh|new)$/.test(name) && v instanceof Ref;
    if (isNew) this.#made.add(v.id);
    if (isNew && (isLiteral || kind === 'filled object' || (kind === 'array' && length)))
      this.#literals.add(String(v.id));
    if (isNew && v.what === 'Array') {
      this.#set(this.#own, `${v.id}.length`, !this.#incoming.has(node));
      this.#set(this.#fixed, `${v.id}.length`, kind === 'array' && !length);
      this.#set(this.#ofCode, `${v.id}.length`, !this.#incoming.has(node));
    }
    if (name === 'new' && /^(Weak)?Map$/.test(node.callee?.v?.about) && !args.length) this.#maps.add(String(v?.id));
    if (node.callee?.v?.what === 'function') return; // What it writes is seen
    const passed = [receiver, ...args].map((x) => x?.v).filter((x) => x instanceof Ref);
    for (const { id } of passed) {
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
    if (!this.#passed.has(object)) this.#passed.set(object, new Set());
    this.#passed.get(object).add(call);
  }
  /**
   * What the interpreter was called with: `true` for an object that a call got in which the program runs, `early` if
   * all of them were over before, such as `new VM(code, constants)`.
   */
  isPassed({ id }) {
    const calls = this.#passed.get(id);
    if (!calls) return false;
    return this.#running.some((call) => calls.has(call)) || 'early';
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
