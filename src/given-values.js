// Values that stand in the code and all the same can be others the next time: what a function was called with, what was
// calculated from it, and what came out of a branch that could have gone the other way, `y = x > 9 ? 7 : 3`. Shadow
// works with constants wherever it can, so such a value looks like one that the script wrote down for itself.
//
// An exception is such a branch as well: whatever is in a `try` can have been left out.
import { noteBook } from './node-notes.js';
import { triesOf, writtenBetween } from './other-ways.js';
import { isFixed, OTHER, Ref } from './shadow.js';
import { isStandard } from './standard.js';

const isObject = (v) => v instanceof Ref && v.what !== 'scope';
// `Math` in `(function (m) { … })(Math)`: the script itself says which object it is. One that a branch picked is known
// from the branch.
export const isStandardObject = ({ op, args, v }) =>
  op === 'cell' && v instanceof Ref && args[0].v?.about === 'global' && args[1].op === 'const' && isStandard(args[1].v);
// `'ab'.repeat(3)` and `atob('Zm9v')`: a built-in function that got nothing but plain values and gives the same for
// them each time. What is in an object can be something else the next time.
const SAME =
  /^(repeat|pad(Start|End)|to(Upper|Lower)Case|trim(Start|End)?|lastIndexOf|atob|btoa|(de|en)codeURI(Component)?)$/;
const isPlain = ({ v }) => v !== OTHER && !(v instanceof Ref);
const givesTheSame = ({ op, callee, args, pure, name }) =>
  op === 'call' &&
  callee?.v?.what === 'native' &&
  (pure || SAME.test(name)) &&
  args.every((a) => isPlain(a) || isStandardObject(a));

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
  // The given values that one is made of. Calculations share their parts, so each part is asked once, and they can be
  // as long as what the script has done, so this does not call itself.
  *#givenIn(node, isDone) {
    const seen = new Set();
    for (const left = [node]; left.length;) {
      const part = left.pop();
      if (this.#notes.get(part) !== undefined) yield part;
      else if (part.args.length && !seen.has(part) && !isDone?.(part)) left.push(...(seen.add(part) && part.args));
    }
  }
  has(node) {
    return !this.#givenIn(node).next().done;
  }
  /**
   * The same without what only calls were given that are over: `const seed = hash('text')`. The script called hash()
   * with a text of its own, so what came back is its own as well.
   */
  isOpen(node) {
    for (const part of this.#givenIn(node, (a) => this.#settled.get(a)))
      if (!this.#sources.get(part)?.isOver) return true;
    return false;
  }
  /** Whether the code says all that it was made of, also in an earlier round of a loop, or got it as an argument. */
  isSaid(node) {
    if (!node) return true;
    const answer = (a) => (isFixed(a) ? true : this.#said.get(a));
    for (const left = [node]; left.length;) {
      const part = left.at(-1);
      const { op, args } = part;
      const isLetter = op === 'cell' && typeof args[0].v === 'string';
      const isOther = !args.length || (/^(cell|given|reg|call)$/.test(op) && !isLetter && !givesTheSame(part));
      const next = isOther ? undefined : args.find((a) => answer(a) !== true && !isStandardObject(a));
      if (answer(part) !== undefined) left.pop();
      else if (next && answer(next) === undefined) left.push(next);
      else this.#said.set(part, !isOther && !next);
    }
    return answer(node);
  }
  // Where a value comes from that was given: undefined if it was not.
  #sourceOf(node) {
    const found = Array.from(this.#givenIn(node), (part) => this.#sources.get(part) ?? null);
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
    // Null, that it came from outside, is an answer as well.
    const given = this.isSaid(asked) ? this.#sourceOf(asked) : null;
    const source = given === undefined ? frame : given;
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
  /** `key`: only for who asks which objects are chosen. The clock can choose one too, `tables[Date.now() % 2]`. */
  load(node, { v: object }, key) {
    if (!isObject(object)) return;
    if (this.#holding.has(object.id)) this.#give(node, null);
    if (key && (this.chosen.has(object.id) || this.isOpen(key) || !this.isSaid(key))) this.finds(node.v);
  }
  /** `tables[n]`: another input finds another object there, and another one in that. */
  finds(v) {
    if (isObject(v)) this.chosen.add(v.id);
  }

  #give(node, source) {
    const before = this.#sourceOf(node); // Also of what it was made of
    this.#sources.set(node, before === undefined ? source : outermost([before, source]));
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
