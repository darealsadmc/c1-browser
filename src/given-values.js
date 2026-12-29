// Values that stand in the code and all the same can be others the next time: what a function was called with, what was
// calculated from it, and what came out of a branch that could have gone the other way, `y = x > 9 ? 7 : 3`. Shadow
// works with constants wherever it can, so such a value looks like one that the script wrote down for itself.
//
// Not followed: a value that an exception picked, `try { f(x); y = 1 } catch { y = 2 }`.
import { isFixed, Ref } from './shadow.js';
import { isStandard } from './standard.js';

const isObject = (v) => v instanceof Ref && v.what !== 'scope';
// `Math` in `(function (m) { … })(Math)`: the script itself says which object it is. One that a branch picked is known
// from the branch.
export const isStandardObject = ({ op, args, v }) =>
  op === 'cell' && v instanceof Ref && args[0].v?.about === 'global' && args[1].op === 'const' && isStandard(args[1].v);

// Collects them while a Shadow goes through a recording. The methods are called with what its eyes of the same name
// are called with.
export class GivenValues {
  #nodes = new WeakSet();
  #picked = new WeakSet(); // Those of them that a branch picked
  #holding = new Set(); // Objects that such a value was put into
  #choices = new Map(); // Function -> offset of a branch -> { end, returns }, see choiceAt()
  #frame = null; // The function that runs
  #shadow;
  watch(shadow) {
    this.#shadow = shadow;
  }
  // Calculations share their parts, so each part is asked once.
  has(node, seen = new Set()) {
    if (this.#nodes.has(node)) return true;
    if (!node.args.length || seen.has(node)) return false;
    seen.add(node);
    return node.args.some((a) => this.has(a, seen));
  }
  /** Whether another way of a branch would have left another value there. */
  isPicked(node) {
    return this.#picked.has(node);
  }
  /** Whether an object was there before a branch that decided about what is done now. */
  isChosen(id) {
    return id <= (this.#frame?.choice?.newest ?? this.#frame?.before ?? 0);
  }

  enter(frame, caller, passed) {
    this.#frame = frame;
    // The newest object there was when a function above it chose for the last time.
    frame.before = caller?.choice?.newest ?? caller?.before ?? 0;
    for (const node of passed) if (node && !isStandardObject(node)) this.#nodes.add(node);
  }
  // What a function gives was chosen if one of its other ends hangs on a branch.
  leave(frame, caller) {
    if (frame.choice || frame.isChosen) this.#pick(frame.acc);
    this.#frame = caller;
  }
  at(_, frame, { offset }) {
    if (frame.choice && offset >= frame.choice.end) this.#settle(frame);
  }
  branch(asked, _, frame, instruction) {
    const { end, returns } = this.#choiceAt(frame.code, instruction);
    if (frame.choice?.end >= end && (frame.isChosen || !returns)) return;
    if (isFixed(asked) && !this.has(asked)) return;
    frame.isChosen ||= returns;
    if (end <= instruction.next) return;
    frame.choice = {
      end: Math.max(frame.choice?.end ?? 0, end),
      newest: this.#shadow.newest,
      puts: frame.choice?.puts ?? new Set(),
    };
  }
  pick(asked, frame, instruction) {
    this.branch(asked, true, frame, instruction);
  }
  put(frame, name) {
    frame.choice?.puts.add(name);
  }
  // Two constants that were calculated with, and the constant that came out.
  folded(node, a, b) {
    if (this.#nodes.has(a) || this.#nodes.has(b)) this.#nodes.add(node);
  }
  write(_, node, { v: object }) {
    if (isObject(object) && this.has(node)) this.#holding.add(object.id);
  }
  load(node, { v: object }) {
    if (isObject(object) && this.#holding.has(object.id)) this.#nodes.add(node);
  }

  #pick(node) {
    this.#nodes.add(node);
    this.#picked.add(node);
  }

  // Both ways met again: what was put somewhere since could be something else.
  #settle(frame) {
    this.#pick(frame.acc);
    for (const name of frame.choice.puts) {
      const node = frame.regs.get(name)?.node;
      if (node) this.#pick(node);
    }
    frame.choice = null;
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
