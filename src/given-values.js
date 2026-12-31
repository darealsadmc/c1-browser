// Values that stand in the code and all the same can be others the next time: what a function was called with, what was
// calculated from it, and what came out of a branch that could have gone the other way, `y = x > 9 ? 7 : 3`. Shadow
// works with constants wherever it can, so such a value looks like one that the script wrote down for itself.
//
// An exception is such a branch as well: whatever is in a `try` can have been left out.
import { noteBook } from './node-notes.js';
import { triesOf, writtenBetween } from './other-ways.js';
import { isFixed, Ref } from './shadow.js';
import { isStandard } from './standard.js';

const isObject = (v) => v instanceof Ref && v.what !== 'scope';
// `Math` in `(function (m) { … })(Math)`: the script itself says which object it is. One that a branch picked is known
// from the branch.
export const isStandardObject = ({ op, args, v }) =>
  op === 'cell' && v instanceof Ref && args[0].v?.about === 'global' && args[1].op === 'const' && isStandard(args[1].v);

// Of calls that values come from: the one that is over last, and null, no call at all, if that is among them.
const outermost = (sources) => {
  if (sources.includes(null)) return null;
  const open = sources.filter((frame) => !frame.isOver);
  return open.reduce((a, b) => (b.depth < a.depth ? b : a), open[0] ?? sources[0]);
};

const newestBefore = (frame) => (frame ? frame.choices.reduce((most, c) => Math.max(most, c.newest), frame.before) : 0);

// Collects them while a Shadow goes through a recording. The methods are called with what its eyes of the same name
// are called with.
export class GivenValues {
  /** Numbers of objects that another way would have put another one in the place of. */
  chosen = new Set();
  /** Instruction that reads a variable of several functions -> { writers }, see writersIn() in src/other-ways.js. */
  variables = new Map();
  /** Function -> where it stands when what is asked about begins. A `try` around that place was not left before. */
  until = new Map();
  #notes = noteBook(); // Of a node that is such a value: whether a branch picked it
  #sources = noteBook(); // The call that it was given to, or null if more than such a call is in it
  // Of a node, that isOpen() said no when it was put somewhere. A later choice is about its parts.
  #settled = noteBook();
  #said = noteBook(); // Of a node, whether isSaid() found that it is
  #holding = new Set(); // Objects that such a value was put into
  #choices = new Map(); // Function -> offset of a branch -> { end, returns }, see choiceAt()
  #others = new Map(); // Instruction that opens a choice -> what the other way writes, always the same
  #frame = null; // The function that runs
  #shadow;
  watch(shadow) {
    this.#shadow = shadow;
  }
  // Calculations share their parts, so each part is asked once.
  has(node, seen = new Set()) {
    if (this.#notes.get(node) !== undefined) return true;
    if (!node.args.length || seen.has(node)) return false;
    seen.add(node);
    return node.args.some((a) => this.has(a, seen));
  }
  /**
   * The same without what only calls were given that are over: `const seed = hash('text')`. The script called hash()
   * with a text of its own, so what came back is its own as well.
   */
  isOpen(node, seen = new Set()) {
    if (this.#notes.get(node) !== undefined) return !this.#sources.get(node)?.isOver;
    if (!node.args.length || seen.has(node) || this.#settled.get(node)) return false;
    seen.add(node);
    return node.args.some((a) => this.isOpen(a, seen));
  }
  /** Whether the code says all that it was made of, also in an earlier round of a loop, or got it as an argument. */
  isSaid(node) {
    if (!node || isFixed(node)) return true;
    const known = this.#said.get(node);
    if (known !== undefined) return known;
    const isLetter = node.op === 'cell' && typeof node.args[0].v === 'string';
    const isOther = /^(cell|given|reg|call)$/.test(node.op) && !isLetter;
    const isSaid = !isOther && node.args.length > 0 && node.args.every((a) => this.isSaid(a));
    this.#said.set(node, isSaid);
    return isSaid;
  }
  // Where a value comes from that was given: undefined if it was not.
  #sourceOf(node, found = [], seen = new Set()) {
    if (this.#notes.get(node) !== undefined) found.push(this.#sources.get(node) ?? null);
    else if (!seen.has(node)) for (const a of seen.add(node) && node.args) this.#sourceOf(a, found, seen);
    return found.length ? outermost(found) : undefined;
  }
  /** Whether another way of a branch would have left another value there. */
  isPicked(node) {
    return this.#notes.get(node) === true;
  }
  /** Whether an object was there before a branch that decided about what is done now. */
  isChosen(id) {
    return id <= newestBefore(this.#frame);
  }

  enter(frame, caller, passed) {
    this.#frame = frame;
    // The newest object there was when a function above it chose for the last time.
    frame.before = newestBefore(caller);
    frame.choices = []; // Those that are open: the ways that part have not met again. The first to end is the last
    [frame.depth, frame.isOver] = [(caller?.depth ?? 0) + 1, false];
    const source = caller ? frame : null;
    for (const node of passed)
      if (node && !isStandardObject(node)) this.#give(node, this.isOpen(node) ? this.#sourceOf(node) : source);
  }
  // What a function gives was chosen if one of its other ends hangs on a branch.
  leave(frame, caller) {
    const sources = frame.choices.map((c) => c.source);
    if (frame.isChosen) sources.push(frame.chosenBy);
    if (sources.length) this.#choose(frame.acc, outermost(sources));
    [this.#frame, frame.isOver] = [caller, true];
  }
  at(_, frame, instruction) {
    if (!frame.choices) this.enter(frame, null, []); // It was running where a part of a trace begins
    while (frame.choices.length && instruction.offset >= frame.choices.at(-1).end) this.#settle(frame);
    [frame.earlier, frame.now] = [frame.now, instruction];
    const attempt = instruction.name === 'Mov' && triesOf(frame.code).get(instruction);
    if (!attempt) return;
    const until = this.until.get(frame.code.number);
    if (until > instruction.offset && until < attempt.end) return;
    if (attempt.returns) [frame.isChosen, frame.chosenBy] = [true, null];
    this.#open(frame, instruction, attempt.end, null);
  }
  branch(asked, _, frame, instruction) {
    const { end, returns } = this.#choiceAt(frame.code, instruction);
    const known = frame.choices.find((c) => c.from === instruction.offset);
    if (known?.source === null && (frame.isChosen || !returns)) return;
    if (isFixed(asked) && !this.has(asked)) return;
    if (this.#isFirst(asked, frame, instruction.next, end)) return;
    const source = this.isSaid(asked) ? (this.#sourceOf(asked) ?? frame) : null;
    if (returns) frame.chosenBy = outermost([...(frame.isChosen ? [frame.chosenBy] : []), source]);
    frame.isChosen ||= returns;
    if (known) known.source = outermost([known.source, source]);
    else if (end > instruction.next) this.#open(frame, instruction, end, source);
  }
  // `E || (E = {})`, as enums and namespaces begin: nothing but this branch gives the variable a value, so it is empty
  // the first time, whatever the input was.
  #isFirst(asked, { code, earlier }, from, end) {
    if (asked.v !== undefined || asked.op !== 'cell') return false;
    const { writers = [] } = this.variables.get(earlier) ?? {};
    return (
      writers.length > 0 && writers.every((w) => w && code.at.get(w.offset) === w && w.offset >= from && w.offset < end)
    );
  }
  #open(frame, instruction, end, source) {
    const { offset: from, next } = instruction;
    if (frame.choices.some((c) => c.from === from)) return;
    const { newest } = this.#shadow;
    let others = this.#others.get(instruction);
    if (!others) this.#others.set(instruction, (others = writtenBetween(frame.code, next, end)));
    frame.choices.push({ from, end, newest, puts: new Set(), others, source });
    frame.choices.sort((a, b) => b.end - a.end);
  }
  pick(asked, frame, instruction) {
    this.branch(asked, true, frame, instruction);
  }
  put(frame, name) {
    for (const { puts } of frame.choices) puts.add(name);
  }
  // A register is read that was written in an earlier step: it holds what it held.
  aged(node, was) {
    if (this.isSaid(was)) this.#said.set(node, true);
    const note = this.#notes.get(was);
    if (note === undefined && !this.has(was)) return;
    this.#sources.set(node, this.#sourceOf(was));
    this.#notes.set(node, note ?? false);
  }
  // Two constants that were calculated with, and the constant that came out.
  folded(node, a, b) {
    const given = [a, b].filter((x) => this.#notes.get(x) !== undefined);
    if (given.length) this.#give(node, outermost(given.map((x) => this.#sourceOf(x))));
  }
  write(_, node, { v: object }) {
    // What a call leaves behind says what it was given, `init(7)`. A choice that is open can have led here as well.
    const isLeft = this.isOpen(node) || this.#frame?.choices.some(({ source }) => !source?.isOver);
    if (!isLeft) this.#settled.set(node, true);
    if (!this.has(node)) return;
    if (isLeft) this.#give(node, null);
    if (isObject(object)) this.#holding.add(object.id);
  }
  load(node, { v: object }) {
    if (isObject(object) && this.#holding.has(object.id)) this.#give(node, null);
  }

  #give(node, source) {
    this.#sources.set(node, this.#notes.get(node) === undefined ? source : outermost([this.#sourceOf(node), source]));
    if (this.#notes.get(node) === undefined) this.#notes.set(node, false);
  }
  #pick(node, source) {
    this.#give(node, source);
    this.#notes.set(node, true);
  }
  // Both ways met again: what was put somewhere since could be something else, and so could what the other way puts.
  #settle(frame) {
    const { puts, others, source } = frame.choices.pop();
    if (others.has('acc')) this.#choose(frame.acc, source);
    else this.#pick(frame.acc, source);
    for (const name of new Set([...puts, ...others])) {
      const node = frame.regs.get(name)?.node;
      if (node && others.has(name)) this.#choose(node, source);
      else if (node) this.#pick(node, source);
    }
  }
  // One that another way would have put another object in the place of.
  #choose(node, source) {
    this.#pick(node, source);
    if (!isObject(node.v)) return;
    this.chosen.add(node.v.id);
    this.#holding.add(node.v.id);
  }
  #choiceAt(code, instruction) {
    if (!this.#choices.has(code)) this.#choices.set(code, new Map());
    const known = this.#choices.get(code);
    if (!known.has(instruction.offset)) known.set(instruction.offset, choiceAt(code, instruction));
    return known.get(instruction.offset);
  }
}

// Where the ways of a branch have met again, and whether one of them leaves the function before. Everything that a jump
// on the way leads over belongs to it. A way that ends in an exception gives no other value.
function choiceAt({ at }, { offset, name, next }) {
  let end = next;
  let returns = false;
  // The jump to the default of a switch stands right behind it.
  if (name.startsWith('Switch')) end = at.get(next)?.next ?? next;
  for (let i = at.get(offset); i && i.offset < end; i = at.get(i.next)) {
    if (i.name === 'Return') returns = true;
    if (i.name.startsWith('Jump') && i.name !== 'JumpLoop') end = Math.max(end, i.operands.at(-1));
  }
  return { end, returns };
}
