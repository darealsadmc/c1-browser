// Which values stay known by how they were made when an instruction of a VM begins. Shadow forgets every formula there,
// because what an instruction did is told by what was in the places before it. What was made of the number of the
// instruction, and operands that the interpreter has read ahead, say something about this instruction and stay.
//
// A rule is made when an instruction begins and holds all that it goes by: nodes, numbers, and tables that the lift
// fills. It asks nothing of the lift that can be another one later. So another program can work by the same rule.
import { countedFrom } from './counted-from.js';
import { noteBook } from './node-notes.js';
import { Ref } from './shadow.js';

const isScope = (v) => v instanceof Ref && v.what === 'scope';
const isConst = ({ op }) => op === 'const';

/**
 * How many steps of the position a value is, counted from the position or from what this instruction was read by, and
 * 0 if it is neither. `run`: { pc, by }, the name of the position and how many places one step of it is. `origin`: what
 * countedFrom() gave for the address of the instruction. `nameOf` gives the name of a variable of the interpreter.
 */
export function stepsOfPosition(node, { pc, by: whole }, origin, nameOf) {
  if (typeof node.v !== 'number' || pc === undefined) return 0;
  const { node: from, by } = countedFrom(node);
  // The same as what this instruction was read by: `p` came out of an operand, or off a stack, and was copied.
  if (from === origin?.node && from.op !== 'const') return by === origin.by ? whole : by * whole === origin.by ? 1 : 0;
  return pc === nameOf(from) ? by : 0;
}

/** Only one node: which instruction this is does not change while it runs. */
export class KeptNode {
  #node;
  constructor(node) {
    this.#node = node;
  }
  keeps(node) {
    return node === this.#node;
  }
}

// Which values were made of nothing but the program, at places counted from the position: operands that an interpreter
// reads ahead, and copies of the position. What was written over during the run is none. `counts` says which addresses
// count, `others` are values that do not.
class MadeOfProgram {
  #tables;
  #run; // { program, asWritten }, of the instruction, when another run may be on
  #counts;
  #known;
  constructor(tables, run, counts, others = []) {
    this.#tables = tables;
    this.#run = run;
    this.#counts = counts;
    this.#known = new Map(others.map((node) => [node, false]));
  }
  has(node) {
    return this.#isIt(node) && this.#readsIt(node);
  }
  #isIt(node) {
    if (isConst(node) || this.#counts(node)) return true;
    if (!this.#known.has(node)) this.#known.set(node, this.#isMade(node));
    return this.#known.get(node);
  }
  #isMade(node) {
    const { nameOf, unitAt, rewritten } = this.#tables;
    const { program, asWritten } = this.#run;
    const [object, key] = node.args;
    if (node.op === 'cell' && !isScope(object.v))
      return unitAt(node).program === program && this.#isIt(key) && !rewritten.wasPut(program, key.v);
    // An alphabet stands in the code.
    if (node.op === 'cell') return typeof node.v === 'string' && asWritten.has(nameOf(node));
    // What `Number.parseInt` is taken from says nothing.
    const isFree = (a, n) => n === 0 && node.op === 'call' && node.pure && a.v instanceof Ref;
    return node.args.length > 0 && node.args.every((a, n) => isFree(a, n) || this.#isIt(a));
  }
  #readsIt(node) {
    if (this.#counts(node) || (node.op === 'cell' && !isScope(node.args[0].v))) return true;
    return node.args.some((a) => this.#readsIt(a));
  }
}

/**
 * What an instruction keeps. `value` is what picked its code, `read` how that was read, at the address `key`. `now` is
 * its number, and higher for each one. `origin` is what the address was counted from, or null if values that were read
 * ahead are not looked for, and `position` what the program counter got last.
 */
class KeptByInstruction {
  #about;
  #ahead = null; // MadeOfProgram
  constructor(tables, about) {
    this.#about = { ...about, ...tables };
    const { origin, value, read, run } = about;
    if (origin) this.#ahead = new MadeOfProgram(tables, run, this.#isBehindAddress(), [read, value]);
  }
  // `cell` is the place that is read now. Read once more at its own place, an entry of the program is found by the
  // position of now.
  keeps(node, cell) {
    return this.#isOwn(node) || ((!cell || node.cell !== cell) && this.#isAhead(node));
  }
  // The numbers of this instruction stay known as what they are. Each is asked only once: a value that is used twice
  // in each of many calculations would be asked without an end.
  #isOwn(node) {
    const { value, read, now, belongs } = this.#about;
    if (node === value || node === read) return true;
    if (!node.args.length) return false;
    const yes = 2 * now + 1;
    const known = belongs.get(node);
    if (known === yes || known === yes - 1) return known === yes;
    const isOwn = node.args.some((a) => this.#isOwn(a)) && node.args.every((a) => isConst(a) || this.#isOwn(a));
    belongs.set(node, isOwn ? yes : yes - 1);
    return isOwn;
  }
  // The position itself begins anew with each instruction, or its formula would grow with every step.
  #isAhead(node) {
    const { position, elsewhere, now } = this.#about;
    return !!this.#ahead && node !== position && !(elsewhere.get(node) < now) && this.#ahead.has(node);
  }
  // Which addresses count: those from the one of this instruction on. The position can have moved on since.
  #isBehindAddress() {
    const { origin, key, run, nameOf } = this.#about;
    // The position that this instruction was read with, and its address without what stands before the program.
    let [own, least] = [undefined, key.v];
    for (let node = key; node && node !== origin.node; node = node.args.find((a) => !isConst(a))) {
      const by = stepsOfPosition(node, run, origin, nameOf);
      if (by === 1) own ??= node.v;
      else if (by === run.by) least = Math.min(least, node.v);
    }
    own ??= origin.node.v;
    if (run.by === 1) least = own;
    // An operand of the instruction before this one says nothing about this one: another way can lead here.
    return (node) => {
      const by = stepsOfPosition(node, run, origin, nameOf);
      if (!by || (by !== 1 && by !== run.by) || countedFrom(node).node !== origin.node) return false;
      return node.v >= (by === run.by ? least : own);
    };
  }
}

/**
 * The rules of one walk. `nameOf(node)` gives the name of a variable of the interpreter, `unitAt(node)` which program a
 * read of a list belongs to, and `rewritten.wasPut(program, address)` whether something was written there.
 */
export class KeptFormulas {
  #tables;
  #elsewhere = noteBook(); // What was put into a place of the program, such as a register or stack -> when
  // Twice the number of the instruction that a node was asked for, and one more if it is a part of it
  #belongs = noteBook();
  constructor(tables) {
    this.#tables = tables;
  }
  /** A value was put into a place that not every instruction writes to, while the instruction `now` ran. */
  wasPut(node, now) {
    if (this.#elsewhere.get(node) === undefined) this.#elsewhere.set(node, now);
  }
  ofInstruction(about) {
    return new KeptByInstruction(this.#tables, { ...about, elsewhere: this.#elsewhere, belongs: this.#belongs });
  }
  /** Asks of a value whether it was made of the program alone, at places counted from the position. */
  ofProgram(run, origin) {
    const { nameOf } = this.#tables;
    const made = new MadeOfProgram(this.#tables, run, (node) => stepsOfPosition(node, run, origin, nameOf) > 0);
    return (node) => made.has(node);
  }
}
