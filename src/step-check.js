// Goes once through a trace of every step (engine/v8/steps.h) with plain values and no formulas. Every value that V8
// wrote down and that follows from the ones before is worked out here and compared, and it is much quicker than
// src/shadow.js. What comes out is an index: large programs go the same few ways again and again, and a formula has to
// be made only once for each.
//
// A stretch is what one function runs between two loop heads, without the functions it calls. Its way is which
// bytecodes it ran, in this order. A short store counts whether V8 wrote it down as a step or ran it itself.
//
// The bytecodes of a function are kept as lists of numbers. Each straight piece of them becomes one function, which is
// made from these numbers and words of our own, never from a text of the page. Where a page may not make functions, one
// loop runs the numbers, up to twice as slowly and with the same results.
import { outputsOf, row, ruleOf } from './bytecodes.js';
import { spend } from './limit.js';
import { longTexts } from './long-texts.js';
import { CALC, MOST_PIECES, OTHER, Ref, TWO, TYPES, codesOf, equal, isSame, stepsOf, typeOf } from './shadow.js';

const FIRST = 1 << 12; // Stretches there is room for at the beginning
const PROOF = 300; // Entries that have to fit before the reader begins again behind a hole
const MOST_ARGUMENTS = 300;
const SPARE = 1 << 16;
const MOST_LETTERS = 1024; // Of a text that a trace describes, see kMostText in engine/v8/steps.cc
const SNAPSHOT = 1 << 21; // Bytes of the trace between two places where a reader can begin again
export const NO_CALLER = 0xffffffff;
const CUT = 'the trace ends inside of a number';

const zigzag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);
const isPlain = (v) => v !== OTHER && !(v instanceof Ref);

function two(op, a, b) {
  if (isPlain(a) && isPlain(b)) return CALC[op](a, b);
  return /^==/.test(op) ? equal(a, b, op === '===') : OTHER;
}
function one(op, a) {
  if (isPlain(a)) return CALC[op](a);
  if (op === '!') return false;
  return op === 'bool' ? true : OTHER;
}

const SIGNS = [...new Set(Object.values(TWO))];
const [ADD, SUB, MUL, OR, XOR, AND, LEFT, RIGHT, UNSIGNED, SAME, LESS, MORE] =
  ['+', '-', '*', '|', '^', '&', '<<', '>>', '>>>', '===', '<', '>'].map((sign) => SIGNS.indexOf(sign)); // prettier-ignore
// Two numbers are by far the most common.
function calculated(sign, a, b) {
  if (typeof a !== 'number' || typeof b !== 'number') return two(SIGNS[sign], a, b);
  switch (sign) {
    case ADD:
      return a + b;
    case SUB:
      return a - b;
    case MUL:
      return a * b;
    case OR:
      return a | b;
    case XOR:
      return a ^ b;
    case AND:
      return a & b;
    case LEFT:
      return a << b;
    case RIGHT:
      return a >> b;
    case UNSIGNED:
      return a >>> b;
    case SAME:
      return a === b;
    case LESS:
      return a < b;
    case MORE:
      return a > b;
    default:
      return CALC[SIGNS[sign]](a, b);
  }
}

// What an instruction does to the registers and the accumulator, with up to three numbers `x`, `y` and `z`.
const NOTHING = 0;
const LOAD = 1; // accumulator = register x
const STORE = 2; // register x = accumulator
const MOVE = 3; // register y = register x
const NUMBER = 4; // accumulator = x
const FIXED = 5; // accumulator = VALUES[x]
const CONSTANT = 6; // accumulator = constant x of the function
const CALCULATE = 7; // accumulator = register y, sign x, accumulator
const WITH_NUMBER = 8; // accumulator = accumulator, sign x, y
const CHANGE = 9; // accumulator = ONES[x] of the accumulator
const COMPARE = 10; // accumulator = whether it is VALUES[x]
const TYPE = 11; // accumulator = its type, or whether it is TYPES[x]
const COUNT = 12; // register x = register x + 1
const PUT = 13; // object in register x, key in register y, or in constant z
const CALL = 14; // function in register x, `lists` has the receiver and the arguments
const CONTEXT = 15; // the number of a scope follows
const SPOIL = 16; // the registers of `lists` get something that is not known
const GET = 17; // object in register x, key in register y, or in constant z, or in the accumulator
const PUT_KEPT = 18; // like PUT, and the accumulator stays
// The same in words, for those who follow the registers themselves.
const KINDS = [
  ...['nothing', 'load', 'store', 'move', 'number', 'fixed', 'constant', 'calculate', 'with-number', 'change'],
  ...['compare', 'type', 'count', 'put', 'call', 'scope', 'spoil', 'get', 'put'],
];
const VALUES = [undefined, null, true, false, OTHER];
const ONES = ['neg', 'not', 'number', 'bool', '!'];
const SIMPLE = {
  LdaZero: [NUMBER, 0],
  LdaUndefined: [FIXED, 0],
  LdaNull: [FIXED, 1],
  LdaTrue: [FIXED, 2],
  LdaFalse: [FIXED, 3],
  LdaTheHole: [FIXED, 4],
  LdaTdzHole: [FIXED, 4],
  JumpLoop: [FIXED, 4],
  StaGlobal: [FIXED, 4],
  Inc: [WITH_NUMBER, ADD, 1],
  Dec: [WITH_NUMBER, SUB, 1],
  Negate: [CHANGE, 0],
  BitwiseNot: [CHANGE, 1],
  ToNumber: [CHANGE, 2],
  ToNumeric: [CHANGE, 2],
  ToBoolean: [CHANGE, 3],
  ToBooleanLogicalNot: [CHANGE, 4],
  LogicalNot: [CHANGE, 4],
  TestUndefined: [COMPARE, 0],
  TestNull: [COMPARE, 1],
  TypeOf: [TYPE, -1],
};
const LEAVES =
  /^(PushContext|PopContext|Return|Jump(Constant)?|ThrowReferenceErrorIfTdzHole|SwitchOnSmiNoFeedback|StaModuleVariable)$/;
const STORES = /^(Set(Named|Keyed)Property|Define(Named|Keyed)OwnProperty(InLiteral)?|StaInArrayLiteral)$/;
const RESIZES = /^(push|pop|shift|splice|unshift)$/; // Built-in functions that make a list longer or shorter
const MOVES_ENTRIES = /^(push|pop|shift|splice|unshift|reverse|sort)$/;
// Bytecodes that change something without naming an object that they write to, or make one that is written so.
const SPECIAL =
  /^(DeleteProperty(Sloppy|Strict)|StaLookupSlot|StaGlobal|StaModuleVariable|CreateMappedArguments|CreateWithContext)$/;

// Of an instruction
const WAITS = 1; // V8 says what comes out
const MOVES = 2;
const ENDS = 4;
const SHORT = 8; // V8 can run this store itself, without a step
const HEAD = 16; // A loop begins here
const SCOPED = 32; // The number of a scope follows
const CALLS = 64;

// When a jump is taken, by its name: what the accumulator must be. For objects that are turned into true or false the
// answer is not known, because V8 has objects that count as false.
export const JUMPS = {
  True: (a) => a === true,
  False: (a) => a === false,
  ToBooleanTrue: (a) => (isPlain(a) ? CALC.bool(a) : undefined),
  ToBooleanFalse: (a) => (isPlain(a) ? !CALC.bool(a) : undefined),
  Null: (a) => a === null,
  NotNull: (a) => a !== null,
  Undefined: (a) => a === undefined,
  NotUndefined: (a) => a !== undefined,
  UndefinedOrNull: (a) => a === undefined || a === null,
};

const LONGEST = 60; // Bytecodes of a piece
// Two numbers for a way, made so that the numbers of a piece can be added at once: number * factor + bytecode.
const FACTORS = [0x01000193, 0x9e3779b1];
const markOf = (offset, n) => {
  const mixed = Math.imul((offset + 1) ^ (offset << 7), n ? 0x85ebca6b : 0xc2b2ae35);
  return mixed ^ (mixed >>> 15);
};
const canGenerate = (() => {
  try {
    return new Function('return true')();
  } catch {
    return false; // The rules of the page forbid it
  }
})();

// The bytecodes of a function, by their offset, with a number for each register.
export class Program {
  pieces = [];
  #uses = [];
  #slots = new Map();
  constructor(code) {
    this.code = code;
    const size = 1 + Math.max(0, ...code.at.keys());
    this.does = new Uint8Array(size);
    this.flags = new Uint8Array(size);
    this.next = new Int32Array(size); // 0 where no instruction begins
    for (const name of ['x', 'y', 'z']) this[name] = new Int32Array(size);
    this.lists = new Map();
    // This reader only checks, and leaves everything with a BigInt to V8, see value().
    this.constants = code.constants.map((c) => (typeof c === 'bigint' ? OTHER : c));
    this.jumps = []; // By offset: one of JUMPS
    for (const i of code.at.values()) this.#take(i);
    for (const offset of code.at.keys()) this.uses(offset); // Now every register has its number
  }
  /** What one bytecode does: { kind, name, x, y, z, registers, waits }, for the eye `runs`. */
  about(offset) {
    const { name } = this.code.at.get(offset);
    const [x, y, z] = [this.x[offset], this.y[offset], this.z[offset]];
    const waits = (this.flags[offset] & WAITS) !== 0;
    return { kind: KINDS[this.does[offset]], name, x, y, z, registers: this.lists.get(offset) ?? [], waits };
  }
  slot(name) {
    if (!this.#slots.has(name)) this.#slots.set(name, this.#slots.size);
    return this.#slots.get(name);
  }
  parameter(n) {
    return this.slot(n ? `a${n - 1}` : '<this>');
  }
  get size() {
    return this.#slots.size;
  }
  get names() {
    return [...this.#slots.keys()];
  }

  #take(i) {
    const { offset, name, next } = i;
    const [does, x = 0, y = 0, z = 0] = this.#doing(i);
    this.does[offset] = does;
    [this.x[offset], this.y[offset], this.z[offset]] = [x, y, z];
    this.next[offset] = next;
    this.jumps[offset] = JUMPS[/^JumpIf(.*?)(Constant)?$/.exec(name)?.[1]];
    const isScoped = /^(Lda|Sta)(Immutable)?(Current)?ContextSlot/.test(name);
    this.flags[offset] =
      (this.#waits(name, does) ? WAITS : 0) |
      (/^(Jump|Switch)/.test(name) ? MOVES : 0) |
      (/^(Return|SuspendGenerator|Throw|ReThrow)$/.test(name) ? ENDS : 0) |
      (/^Star\d+$/.test(name) ? SHORT : 0) |
      (this.code.heads.has(offset) ? HEAD : 0) |
      (isScoped ? SCOPED : 0) |
      (/^(Call|Construct|InvokeIntrinsic)/.test(name) ? CALLS : 0);
  }
  #waits(name, does) {
    if (does === CONTEXT) return name.startsWith('Lda');
    if (does === CALL || does === GET) return true;
    if ((does !== NOTHING && does !== SPOIL) || name === 'Mov') return false;
    const isJump = name.startsWith('JumpIf') && !/^JumpIfForIn/.test(name);
    return !LEAVES.test(name) && !isJump && ruleOf(name) !== 'nothing';
  }
  #doing(i) {
    const { offset, name, operands: o } = i;
    if (name in SIMPLE) return SIMPLE[name];
    const smi = name.endsWith('Smi') && name.slice(0, -3) in TWO;
    if (smi) return [WITH_NUMBER, SIGNS.indexOf(TWO[name.slice(0, -3)]), o[0]];
    if (name in TWO) return [CALCULATE, SIGNS.indexOf(TWO[name]), this.slot(o[0])];
    if (/^Star\d+$/.test(name)) return [STORE, this.slot(`r${name.slice(4)}`)];
    if (/^(Lda|Sta)(Immutable)?(Current)?ContextSlot/.test(name))
      return [CONTEXT, name.startsWith('Sta') ? 1 : 0, name.includes('Current') ? o[0] : o[1]];
    if (/^(Call(Property|UndefinedReceiver|AnyReceiver|WithSpread)|Construct(WithSpread)?\d*$)/.test(name))
      return this.#call(offset, name, o);
    const put = name === 'DefineKeyedOwnPropertyInLiteral' ? PUT_KEPT : PUT;
    if (STORES.test(name)) return [put, this.slot(o[0]), /Named/.test(name) ? -1 : this.slot(o[1]), o[1]];
    switch (name) {
      case 'Star':
        return [STORE, this.slot(o[0])];
      case 'Ldar':
        return [LOAD, this.slot(o[0])];
      case 'Mov':
        if (o[0] !== '<closure>' && o[0] !== '<context>') return [MOVE, this.slot(o[0]), this.slot(o[1])];
        this.lists.set(offset, [this.slot(o[1])]);
        return [SPOIL];
      case 'PushContext': // The scope from before goes into the register
        this.lists.set(offset, [this.slot(o[0])]);
        return [SPOIL];
      case 'GetNamedProperty':
        return [GET, this.slot(o[0]), -1, o[1]];
      case 'GetKeyedProperty':
      case 'GetEnumeratedKeyedProperty':
        return [GET, this.slot(o[0]), -1, -1];
      case 'LdaSmi':
        return [NUMBER, o[0]];
      case 'LdaConstant':
        return [CONSTANT, o[0]];
      case 'ForInStep':
        return [COUNT, this.slot(o[0])];
      case 'TestTypeOf':
        return [TYPE, o[0]];
      default:
    }
    const outputs = outputsOf(i).map((register) => this.slot(register));
    if (!outputs.length && !/Generator$/.test(name)) return [NOTHING];
    this.lists.set(offset, outputs);
    const generator = { SuspendGenerator: 1, ResumeGenerator: 2 }[name] ?? 0;
    return [SPOIL, generator ? this.slot(o[0]) : 0, generator, name === 'ToObject' ? 1 : 0];
  }
  /** The registers that a bytecode reads and writes, as numbers. */
  uses(offset) {
    return (this.#uses[offset] ??= this.#usesOf(this.code.at.get(offset)));
  }
  #usesOf(i) {
    const { name, operands: o } = i;
    const isRegister = (x) => typeof x === 'string' && /^(r\d+|a\d+|<this>)$/.test(x);
    const isShort = /^Star\d+$/.test(name);
    const writes =
      { Star: [o[0]], Mov: [o[1]], PushContext: [o[0]] }[name] ?? (isShort ? [`r${name.slice(4)}`] : outputsOf(i));
    const hasRow =
      /^(Call|Construct|InvokeIntrinsic|SuspendGenerator)(?!ForwardAllArgs)/.test(name) && !/\d$/.test(name);
    const reads = o.flatMap((x, n) => {
      if (!isRegister(x) || /^(Star|PushContext)$/.test(name) || (name === 'Mov' && n === 1)) return [];
      if (hasRow && typeof o[n + 1] === 'number') return row(x, o[n + 1]);
      if (name === 'ForInNext' && n === 2) return row(x, 2);
      return name !== 'Mov' && writes.includes(x) ? [] : [x];
    });
    if (name === 'ForInStep') writes.push(o[0]);
    const slots = (names) => names.filter(isRegister).map((register) => this.slot(register));
    return { reads: slots(reads), writes: slots(writes) };
  }
  #call(offset, name, o) {
    const [, count] = /(\d)$/.exec(name) ?? [];
    const registers = count === undefined ? row(o[1], o[2]) : o.slice(1, 2 + Number(count));
    this.lists.set(offset, registers.map((register) => this.slot(register))); // prettier-ignore
    const hasReceiver = /^Call(Property|AnyReceiver|WithSpread)/.test(name);
    return [CALL, this.slot(o[0]), 0, hasReceiver ? 1 : 0];
  }
}

// Watches nothing by itself. `eyes` may have these, and each costs only when it is there:
//   open(stretch, frame), close(stretch, way, frame)
//                                     a stretch begins; frame.R are the registers, frame.program.names their names
//   enter(frame, caller), leave(frame)  a function begins or has ended; frame.acc is then what it gave, if it returned
//   resume(frame, before)             a generator goes on; `before` is its frame when it stopped
//   call(target, given, hasReceiver, frame, offset)  something is called; the receiver is the first of `given`, if it
//                                     has one. `offset` is where: frame.last is still the piece before
//   resized(name, list, before, given, frame, values, since)  push, pop, shift, splice, unshift, reverse or sort is
//                                     over; `before` is how long the list was, or undefined, `given` how many values
//                                     were given and `values` which, or null. `since`: what `calls` gave when it began
//   calls()                           something for `since`
//   failed(list, frame)               one of them threw an error, and nobody knows how far it came
//   grown(list, isKnown, frame)       an entry was written, and it makes the list longer; or that is not known
//   gave(value, frame, offset)        what a read, a call or one of SPECIAL gave, when V8 has said it
//   special(name, frame, instruction)  one of SPECIAL is about to run
//   touch(object, key, isWrite, frame)  a property is read or written
//   scope(number, slot, isWrite, frame)  the same for a variable of a closure
//   runs(offset, frame)               a bytecode is about to run, also a short store that V8 ran itself
//   caught(frame)                     it goes on behind an error, which is in frame.acc
//   pick(values, frame)               a bytecode of `picks` is about to run with these values
// What an instruction does, as JavaScript with the registers `R` and the accumulator `a`. Everything that is put in is
// an integer out of a list of integers, or a word of ours.
const WORDS = ['undefined', 'null', 'true', 'false', 'OTHER'];
function wordsOf(program, offset, isWatched) {
  const own = wordsFor(program, offset, isWatched);
  const isTold = isWatched && SPECIAL.test(program.code.at.get(offset)?.name);
  const does = isTold ? `f.acc = a; S.special(P, ${offset}, f); ${own}` : own;
  const all = program.picks?.has(offset) ? `f.acc = a; S.pick(P, ${offset}, f); ${does}` : does;
  return program.isFollowed ? `f.acc = a; S.runs(${offset}, f); ${all}` : all;
}
function wordsFor(program, offset, isWatched) {
  const [x, y] = [program.x[offset], program.y[offset]];
  const list = program.lists.get(offset);
  switch (program.does[offset]) {
    case NOTHING:
      return '';
    case LOAD:
      return `a = R[${x}];`;
    case STORE:
      return `R[${x}] = a;`;
    case MOVE:
      return `R[${y}] = R[${x}];`;
    case NUMBER:
      return `a = ${x};`;
    case FIXED:
      return `a = ${WORDS[x]};`;
    case CONSTANT:
      return `a = C[${x}];`;
    case CALCULATE: {
      const areNumbers = "typeof x === 'number' && typeof a === 'number'";
      return `x = R[${y}]; a = ${areNumbers} ? x ${SIGNS[x]} a : two('${SIGNS[x]}', x, a);`;
    }
    case WITH_NUMBER:
      return `a = typeof a === 'number' ? a ${SIGNS[x]} (${y}) : two('${SIGNS[x]}', a, ${y});`;
    case CHANGE:
      return `${x === 2 ? "if (typeof a !== 'number') " : ''}a = one('${ONES[x]}', a);`;
    case COMPARE:
      return `a = two('===', a, ${WORDS[x]});`;
    case TYPE:
      return x < 0 ? 'a = typeOf(a);' : `a = two('===', typeOf(a), TYPES[${x}]);`;
    case COUNT:
      return `R[${x}] = two('+', R[${x}], 1);`;
    case PUT:
    case PUT_KEPT: {
      const put = `${isWatched ? '' : 'if (x instanceof Ref) '}{ f.acc = a; S.put(x, P, ${offset}, f); }`;
      return `x = R[${x}]; ${put}${program.does[offset] === PUT ? ' a = OTHER;' : ''}`;
    }
    case CALL:
      if (!isWatched && !program.z[offset]) return '';
      return `x = R[${x}]; if (x instanceof Ref) S.call(x, P, ${offset}, f);`;
    case GET:
      return isWatched ? `f.acc = a; S.get(P, ${offset}, f);` : '';
    case CONTEXT:
      return isWatched ? `f.acc = a; S.scope(P, ${offset}, f);` : 'S.varint();';
    default:
      if (y || program.z[offset]) return `f.acc = a; S.spoil(f, P, ${offset});`;
      return list.map((register) => `R[${register}] = OTHER;`).join(' ');
  }
}
/** The bytecodes from `offset` to the next jump, call or loop head, and the text of a function that runs them. */
export function pieceOf(program, offset, isWatched = false) {
  const { flags, next } = program;
  const offsets = [offset];
  for (let last = offset; !(flags[last] & (MOVES | ENDS | CALLS)) && offsets.length < LONGEST; offsets.push(last)) {
    if (!(next[next[last]] > 0) || flags[next[last]] & HEAD) break;
    last = next[last];
  }
  // It goes on as long as the trace says that they ran one after another, and gives how many did, with short stores
  // that V8 ran itself. The header of a step is 0, or 4 with a value behind it, and 16 or 20 behind such a store.
  const lines = ['let h = 0, x, n = 1, skipped = false;', wordsOf(program, offset, isWatched)];
  const finish = (at) => {
    if (!(flags[at] & WAITS)) return 'if (h & 4) a = S.check(a, S.value());';
    const gave = isWatched && isTelling(program, at) ? ` S.gave(a, f, ${at});` : '';
    const answered = `a = h & 4 ? S.value() : undefined;${gave}`;
    const learn = `S.learn(R[${program.x[at]}], a);`;
    if (program.does[at] !== GET) return answered;
    if (program.z[at] < 0) return `x = a; ${answered} if (x === 'length') ${learn}`;
    return program.constants[program.z[at]] === 'length' ? `${answered} ${learn}` : answered;
  };
  const stop = (k) => `{ f.acc = a; f.last = ${offsets[k]}; S.steps += n; return ${k}; }`;
  for (let k = 1; k < offsets.length; k++) {
    const [before, now] = [offsets[k - 1], offsets[k]];
    const does = wordsOf(program, now, isWatched);
    const canSkip = (flags[now] & SHORT) !== 0 && k + 1 < offsets.length;
    const read = [
      'h = B[S.p];',
      'if ((h & 3) === 3) h = S.defined();',
      canSkip ? `if (h === 16 || h === 20) { S.p++; ${finish(before)} ${does} skipped = true; } else {` : '',
      `if (h !== 0 && h !== 4) ${stop(k - 1)}`,
      `S.p++; n++; ${finish(before)}`,
      does,
      canSkip ? '}' : '',
    ];
    const isBehindShort = k > 1 && (flags[before] & SHORT) !== 0;
    if (isBehindShort) lines.push('if (skipped) {', 'skipped = false; n++;', does, '} else {', ...read, '}');
    else lines.push(...read);
  }
  lines.push(stop(offsets.length - 1));
  return { offsets, text: `return (S, f, R, a) => { const B = S.bytes; ${lines.join('\n')} };` };
}
// Whether somebody who watches is told what this bytecode gave.
function isTelling({ does, code }, offset) {
  return [GET, CALL, CONTEXT].includes(does[offset]) || SPECIAL.test(code.at.get(offset)?.name);
}
// { run, sums }: for each number of bytecodes that ran, what they add to the two numbers of a way.
function compiled(program, offset, isWatched) {
  const { offsets, text } = pieceOf(program, offset, isWatched);
  const given = { P: program, C: program.constants, OTHER, Ref, TYPES, two, one, typeOf };
  const run = new Function(...Object.keys(given), text)(...Object.values(given));
  const sums = new Int32Array(offsets.length * 4);
  let [one_, two_, first, second] = [0, 0, 1, 1];
  offsets.forEach((at, k) => {
    one_ = (Math.imul(one_, FACTORS[0]) + markOf(at, 0)) | 0;
    two_ = (Math.imul(two_, FACTORS[1]) + markOf(at, 1)) | 0;
    first = Math.imul(first, FACTORS[0]);
    second = Math.imul(second, FACTORS[1]);
    sums.set([first, one_, second, two_], k * 4);
  });
  return { run, sums, offsets };
}

/** Whether a function waits for what a property holds. When another one begins then, it is a getter. */
export const isReading = ({ program, last }) => last >= 0 && program.does[last] === GET;
/** Whether it has just written a property. When another one begins then, it is a setter, or gives the name. */
export const isWriting = ({ program, last }) => last >= 0 && [PUT, PUT_KEPT].includes(program.does[last]);
/** Whether it waits for what a call gives. */
export const isCalling = ({ program, last }) => last >= 0 && program.does[last] === CALL;
// The object whose method a function calls now, if it does.
function receiverOf(f) {
  if (!f || !isCalling(f) || !f.program.z[f.last]) return undefined;
  const v = f.R[f.program.lists.get(f.last)[0]];
  return v instanceof Ref ? v : undefined;
}

export class StepCheck {
  p = 0;
  steps = 0; // That V8 wrote down
  bytecodes = 0; // These, and the short stores it ran without a word
  compared = 0; // Values that both V8 and this gave
  decided = 0; // Jumps that went where the values say
  odd = 0; // Values and jumps that were not the same
  holes = []; // { from, to, why } in bytes of the trace
  firstBehind = Infinity; // The first stretch behind a hole. From there on somebody unseen can have changed anything.
  ways = []; // { code, first, count, steps, offsets }: `first` is a stretch, `offsets` its bytecodes in their order
  stretches = 0;
  way = new Uint32Array(FIRST); // Of each stretch,
  position = new Uint32Array(FIRST); // where it begins in the trace
  caller = new Uint32Array(FIRST); // the stretch that called this function, or NO_CALLER,
  site = new Uint32Array(FIRST); // and the offset of that call: each bytecode runs at most once in a stretch
  #known = new Map();
  #programs = new Map();
  #codes;
  #long;
  #frames = [];
  #ghosts = 0;
  #texts = [];
  #objects = [];
  #words = new Map();
  #lengths = new Map(); // Of lists, by their number
  #suspended = new Map();
  #snapshots = [];
  #nextSnapshot = 0;
  #isAgain = false; // It reads a part a second time, for stateAt()
  #double = new DataView(new ArrayBuffer(8));

  #isWatched;
  #generates;
  #picks;

  // `picks`: Map number of a function -> Set of the offsets in it that `eyes.pick` is called for.
  constructor(records, bytes = stepsOf(records), eyes = {}, { generates = canGenerate, picks = new Map() } = {}) {
    this.eyes = eyes;
    this.#picks = picks;
    this.#isWatched = !!(eyes.touch || eyes.scope || eyes.call || eyes.special || eyes.gave || eyes.runs);
    this.#generates = generates;
    this.#codes = codesOf(records);
    this.#long = longTexts(records);
    this.bytes = bytes;
  }

  varint() {
    const { bytes } = this;
    let b = bytes[this.p++];
    if (b < 128) return b;
    if (b === undefined) throw new Error(CUT);
    let value = b & 127;
    for (let unit = 128; unit < 2 ** 63; unit *= 128) {
      b = bytes[this.p++];
      if (b === undefined) throw new Error(CUT);
      value += (b & 127) * unit;
      if (b < 128) return value;
    }
    throw new Error('a number without an end: the trace cannot be read');
  }
  value() {
    switch (this.varint()) {
      case 0:
        return undefined;
      case 1:
        return null;
      case 2:
        return false;
      case 3:
        return true;
      case 4:
        return zigzag(this.varint());
      case 5:
        this.#double.setUint32(0, this.varint());
        this.#double.setUint32(4, this.varint());
        return this.#double.getFloat64(0);
      case 6:
        return this.#texts[this.varint()] ?? OTHER;
      case 7:
        return this.#objects[this.varint()] ?? OTHER;
      case 8:
        if (!this.#passBigInt()) throw new Error('the length of a BigInt: the trace cannot be read');
        return OTHER;
      default:
        return OTHER;
    }
  }
  // V8 gave `v` where `mine` was worked out.
  check(mine, v) {
    if (v !== OTHER && mine !== OTHER) this.compared++;
    if (mine === v && mine !== 0) return mine;
    if (isSame(mine, v)) {
      // The trace has only the beginning of a long text, and now it is known whole.
      if (v instanceof Ref && v !== mine) this.#texts[v.id] = mine;
      return mine;
    }
    if (v !== OTHER && mine !== OTHER) this.odd++;
    return v;
  }
  // Reads what describes texts and objects, and gives the first byte after it.
  defined() {
    while ((this.bytes[this.p] & 3) === 3) {
      this.varint();
      this.#define();
    }
    return this.bytes[this.p];
  }
  #define() {
    const isText = this.varint();
    const id = this.varint();
    // They go up by one, so there are no more of them than bytes.
    if (id >= this.bytes.length + SPARE) throw new Error('the number of a text or an object: the trace cannot be read');
    if (!isText) {
      const what = this.#word();
      const about = this.#word();
      if (what === 'Array') this.#lengths.set(id, Number(about));
      // The same object as before: what was found out refers to it.
      if (this.#isAgain && this.#objects[id]) return;
      this.#objects[id] = new Ref(id, what, about);
      return;
    }
    const length = this.varint();
    const count = this.varint();
    if (count > MOST_LETTERS) throw new Error('the length of a text: the trace cannot be read');
    const units = new Uint16Array(count);
    for (let n = 0; n < units.length; n++) units[n] = this.varint();
    const here = String.fromCharCode.apply(null, units);
    if (this.#isAgain && this.#texts[id] !== undefined) return;
    const whole = here.length === length ? here : this.#long.whole(here, length);
    this.#texts[id] = whole ?? Object.assign(new Ref(id, 'text', here), { length });
  }
  // Millions of objects have the same few names, so each name is kept once.
  #word() {
    const size = this.varint();
    if (size > this.bytes.length - this.p) throw new Error(CUT);
    const text = this.bytes.latin1Slice(this.p, this.p + size);
    this.p += size;
    if (!this.#words.has(text) && this.#words.size < 10_000) this.#words.set(text, text);
    return this.#words.get(text) ?? text;
  }

  #program(number) {
    if (!this.#programs.has(number)) {
      const code = this.#codes.get(number);
      if (!code) throw new Error('A function without its bytecodes: the trace cannot be read');
      this.#programs.set(
        number,
        Object.assign(new Program(code), { picks: this.#picks.get(number), isFollowed: !!this.eyes.runs }),
      );
    }
    return this.#programs.get(number);
  }

  /**
   * Reads up to this byte. A step can only be read when the bytecodes of its function are known, so where the code of a
   * function or a part of the trace is missing, everything after it is out of step. With `goesOn` it begins again at
   * the next place where a known function starts and everything fits, and `holes` says what was passed over. What was
   * described in there is not known afterwards, so values behind a hole can be missing. Behind a cut a few entries can
   * be misread before one does not fit; where only the code of a function is missing, none are.
   */
  run(until = this.bytes.length, { goesOn = false } = {}) {
    while (this.p < until) {
      spend();
      const from = this.p;
      if (from >= this.#nextSnapshot && !this.#isAgain) this.#takeSnapshot();
      if (!goesOn) {
        this.#entry(from);
        continue;
      }
      try {
        this.#entry(from);
      } catch (error) {
        this.end();
        this.firstBehind = Math.min(this.firstBehind, this.stretches);
        this.p = this.#nextPlace(from + 1);
        this.holes.push({ from, to: this.p, why: error.message });
        this.#takeSnapshot();
      }
    }
    return this;
  }
  #entry(from) {
    const head = this.varint();
    const rest = Math.floor(head / 4);
    if (head % 4 === 0) this.#step(from, zigzag(Math.floor(rest / 2)), rest % 2 === 1);
    else if (head % 4 === 3) this.#define();
    else {
      if (rest) this.#leave(rest);
      if (head % 4 === 1) this.#enter(from);
    }
  }

  /** Whether every step was seen. If not, "nobody else did this" must not be concluded from the trace. */
  get isWhole() {
    return !this.holes.length;
  }

  // Where a known function starts and the next entries fit, or the end.
  #nextPlace(from) {
    const { length } = this.bytes;
    for (let at = from; at < length; at++) if (this.bytes[at] % 4 === 1 && this.#fits(at)) return at;
    return length;
  }
  #fits(at) {
    const running = [];
    this.p = at;
    try {
      for (let n = 0; n < PROOF && this.p < this.bytes.length; n++) if (!this.#fitsNext(running)) return false;
      return true;
    } catch {
      return false; // The end came in the middle
    }
  }
  // Reads an entry without believing it: nothing is kept but where each function stands.
  #fitsNext(running) {
    const head = this.varint();
    const rest = Math.floor(head / 4);
    if (head % 4 === 3) return this.#passDefinition();
    if (head % 4 === 0) {
      const top = running.at(-1);
      if (!top || (rest % 2 && !this.#passValue())) return false;
      const offset = top.next + zigzag(Math.floor(rest / 2));
      if (!(top.program.next[offset] > 0)) return false;
      if (top.program.flags[offset] & SCOPED) this.varint();
      top.next = top.program.next[offset];
      return true;
    }
    if (head % 4 === 2) return rest <= running.length && ((running.length -= rest), true);
    const number = this.varint();
    const given = this.varint();
    if (!this.#codes.has(number) || given > MOST_ARGUMENTS) return false;
    running.length = Math.max(0, running.length - rest);
    running.push({ program: this.#program(number), next: 0 });
    for (let n = given; n; n--) if (!this.#passValue()) return false;
    return true;
  }
  // Its pieces, see bigIntIn() in src/shadow.js.
  // Whether that is as long as one can be
  #passBigInt() {
    const head = this.varint();
    if (head > MOST_PIECES * 2 + 1) return false;
    for (let n = Math.floor(head / 2); n > 0; n--) this.varint();
    return true;
  }
  #passValue() {
    const kind = this.varint();
    if (kind === 5) this.varint();
    if (kind === 8 && !this.#passBigInt()) return false;
    if (kind >= 4 && kind <= 7) this.varint();
    return kind <= 9;
  }
  #passDefinition() {
    const isText = this.varint();
    this.varint();
    if (isText) {
      this.varint();
      const count = this.varint();
      if (count > MOST_LETTERS) return false;
      for (let n = count; n; n--) this.varint();
    } else {
      for (let n = 0; n < 2; n++) {
        const size = this.varint(); // Not in one statement with `p`, which varint() moves as well
        this.p += size;
      }
    }
    return isText < 2 && this.p <= this.bytes.length;
  }
  /** The function that ran in a stretch. */
  codeOf(stretch) {
    return this.#programs.get(this.ways[this.way[stretch]].code)?.code;
  }
  /** How long a list is, or undefined. */
  lengthOf({ id }) {
    return this.#lengths.get(id);
  }
  /** Functions that run now and wait for what their last bytecode gives. */
  get waiting() {
    return this.#frames.filter(({ program, last }) => last >= 0 && program.flags[last] & WAITS);
  }
  // Nothing more comes.
  end() {
    while (this.#frames.length) this.#close(this.#frames.pop());
    this.#ghosts = 0;
    return this;
  }

  #enter(began) {
    this.#endFinished();
    const program = this.#program(this.varint());
    const R = [];
    for (let n = 0, size = this.varint(); n < size; n++) R[program.parameter(n)] = this.value();
    for (let n = 0; n < program.size; n++) if (!(n in R)) R[n] = OTHER;
    const above = this.#frames.at(-1);
    const caller = above?.stretch ?? NO_CALLER;
    const site = Math.max(above?.last ?? 0, 0);
    const frame = { program, R, acc: undefined, next: 0, last: -1, ghosts: this.#ghosts, caller, site, began };
    Object.assign(frame, { stretch: NO_CALLER, begun: 0, one: 0, two: 0, count: 0, path: [] });
    this.#ghosts = 0;
    this.#frames.push(frame);
    this.eyes.enter?.(frame, above);
  }
  #leave(count) {
    for (let n = 0; n < count && this.#frames.length; n++) {
      if (this.#ghosts) this.#ghosts--;
      else {
        const gone = this.#frames.pop();
        this.#ghosts = gone.ghosts;
        this.#close(gone);
        this.eyes.leave?.(gone);
      }
    }
  }
  // Another function begins. One that has run its last bytecode did not call it; see Shadow.
  #endFinished() {
    const top = this.#frames.at(-1);
    if (!top || top.last < 0 || !(top.program.flags[top.last] & ENDS)) return;
    const above = this.#ghosts;
    this.#leave(above + 1);
    this.#ghosts = top.ghosts + 1 + above;
  }

  #step(from, moved, hasValue) {
    const f = this.#frames.at(-1);
    if (!f) throw new Error('A step outside any function');
    const { last, program } = f;
    const { flags, next } = program;
    const v = hasValue ? this.value() : undefined;
    const offset = f.next + moved;
    if (!(next[offset] > 0))
      throw new Error(`No bytecode at ${offset} of ${program.code.name || 'a function'}: the trace cannot be read`);
    if (last < 0) {
      if (hasValue) f.acc = v;
    } else {
      if (flags[last] & MOVES) this.#jump(program.jumps[last], f.acc, moved !== 0);
      const jumped = moved !== 0 && !(flags[last] & MOVES);
      const isStored = jumped && (flags[f.next] & SHORT) !== 0 && next[f.next] === offset;
      // It went on somewhere else, and no jump took it there: an error was caught.
      if (jumped && !isStored) this.#caught(f, v);
      else if (flags[last] & WAITS) this.#answered(f, v);
      else if (hasValue) f.acc = this.check(f.acc, v);
      if (f.resizes) this.#resized(f);
      if (isStored) {
        if (program.isFollowed) this.runs(f.next, f);
        f.R[program.x[f.next]] = f.acc;
        this.#mark(f, f.next);
      }
    }
    if (flags[offset] & HEAD || f.stretch === NO_CALLER) {
      this.#close(f);
      this.#open(f, from);
    }
    if (this.#generates) {
      this.#piece(f, program, offset);
      return;
    }
    this.#mark(f, offset);
    this.steps++;
    f.last = offset;
    f.next = next[offset];
    this.#execute(f, program, offset);
  }
  #caught(f, v) {
    f.acc = v;
    this.eyes.caught?.(f);
    if (!f.resizes) return;
    this.eyes.failed?.(f.resizes.list, f);
    this.#lengths.delete(f.resizes.list?.id);
    f.resizes = null;
  }
  // V8 said what the last bytecode gave.
  #answered(f, v) {
    const { program, last } = f;
    const isLength = isReading(f) && this.#key(program, last, f) === 'length';
    f.acc = v;
    if (this.eyes.gave && isTelling(program, last)) this.eyes.gave(v, f, last);
    if (isLength) this.learn(f.R[program.x[last]], v);
  }
  // These are not private because the functions of pieceOf() call them.
  // V8 said how long a list is. Something that was not seen can have changed it.
  learn(list, length) {
    if (list instanceof Ref && this.#lengths.has(list.id)) this.#lengths.set(list.id, length);
  }
  runs(offset, f) {
    this.eyes.runs(offset, f);
  }
  gave(v, f, offset) {
    this.eyes.gave?.(v, f, offset);
  }
  special(program, offset, f) {
    const i = program.code.at.get(offset);
    this.eyes.special?.(i.name, f, i);
  }
  get(program, offset, f) {
    if (this.eyes.touch) this.eyes.touch(f.R[program.x[offset]], this.#key(program, offset, f), false, f);
  }
  scope(program, offset, f) {
    const number = this.varint();
    if (this.eyes.scope) this.eyes.scope(number, program.y[offset], program.x[offset] === 1, f);
  }
  #jump(isTaken, acc, wasTaken) {
    const answer = isTaken && acc !== OTHER ? isTaken(acc) : undefined;
    if (answer === undefined) return;
    if (answer === wasTaken) this.decided++;
    else this.odd++;
  }
  #mark(f, offset) {
    f.one = (Math.imul(f.one, FACTORS[0]) + markOf(offset, 0)) | 0;
    f.two = (Math.imul(f.two, FACTORS[1]) + markOf(offset, 1)) | 0;
    f.count++;
    f.path.push(offset, 0);
  }
  #piece(f, program, offset) {
    const piece = (program.pieces[offset] ??= compiled(program, offset, this.#isWatched));
    const ran = piece.run(this, f, f.R, f.acc);
    f.next = program.next[f.last];
    const { sums } = piece;
    f.one = (Math.imul(f.one, sums[ran * 4]) + sums[ran * 4 + 1]) | 0;
    f.two = (Math.imul(f.two, sums[ran * 4 + 2]) + sums[ran * 4 + 3]) | 0;
    f.count += ran + 1;
    f.path.push(offset, ran);
  }
  #execute(f, program, offset) {
    const { R } = f;
    if (program.isFollowed) this.runs(offset, f);
    if (program.picks?.has(offset)) this.pick(program, offset, f);
    if (this.eyes.special && SPECIAL.test(program.code.at.get(offset).name)) this.special(program, offset, f);
    const x = program.x[offset];
    switch (program.does[offset]) {
      case NOTHING:
        return;
      case LOAD:
        f.acc = R[x];
        return;
      case STORE:
        R[x] = f.acc;
        return;
      case MOVE:
        R[program.y[offset]] = R[x];
        return;
      case NUMBER:
        f.acc = x;
        return;
      case FIXED:
        f.acc = VALUES[x];
        return;
      case CONSTANT:
        f.acc = program.constants[x];
        return;
      case CALCULATE:
        f.acc = calculated(x, R[program.y[offset]], f.acc);
        return;
      case WITH_NUMBER:
        f.acc = calculated(x, f.acc, program.y[offset]);
        return;
      case CHANGE:
        if (x !== 2 || typeof f.acc !== 'number') f.acc = one(ONES[x], f.acc);
        return;
      case COMPARE:
        f.acc = two('===', f.acc, VALUES[x]);
        return;
      case TYPE:
        f.acc = x < 0 ? typeOf(f.acc) : two('===', typeOf(f.acc), TYPES[x]);
        return;
      case COUNT:
        R[x] = two('+', R[x], 1);
        return;
      case PUT:
        this.put(R[x], program, offset, f);
        f.acc = OTHER;
        return;
      case PUT_KEPT:
        this.put(R[x], program, offset, f);
        return;
      case CALL:
        this.call(R[x], program, offset, f);
        return;
      case GET:
        this.get(program, offset, f);
        return;
      case CONTEXT:
        this.scope(program, offset, f);
        return;
      default:
        this.spoil(f, program, offset);
    }
  }
  // What a bytecode chooses by: the object and the key, both sides of a comparison, a function, or a number.
  pick(program, offset, f) {
    if (!this.eyes.pick) return;
    const [x, y] = [program.x[offset], program.y[offset]];
    const values = {
      [GET]: () => [f.R[x], this.#key(program, offset, f)],
      [CALCULATE]: () => [f.R[y], f.acc],
      [CALL]: () => [f.R[x]],
    }[program.does[offset]]?.() ?? [f.acc];
    this.eyes.pick(values, f);
  }
  put(object, program, offset, f) {
    if (this.eyes.touch) this.eyes.touch(object, this.#key(program, offset, f), true, f);
    if (!(object instanceof Ref) || object.what !== 'Array') return;
    const key = this.#key(program, offset, f);
    const length = this.#lengths.get(object.id);
    if (typeof key !== 'number' || !(key < length))
      this.eyes.grown?.(object, typeof key === 'number' && length !== undefined, f);
    if (typeof key === 'number' && key >= length) this.#lengths.set(object.id, key + 1);
    else if (key === 'length' && typeof f.acc === 'number') this.#lengths.set(object.id, f.acc);
  }
  #key({ y, z, constants }, offset, f) {
    if (y[offset] >= 0) return f.R[y[offset]];
    return z[offset] < 0 ? f.acc : constants[z[offset]];
  }
  // Remembers a call that can change how long a list is, until V8 says what it gave.
  call(target, program, offset, f) {
    const registers = program.lists.get(offset);
    const hasReceiver = program.z[offset] === 1;
    if (this.eyes.call) this.eyes.call(target, registers.map((n) => f.R[n]), hasReceiver, f, offset); // prettier-ignore
    if (!hasReceiver || !(target instanceof Ref) || target.what !== 'native') return;
    if (!(this.eyes.resized ? MOVES_ENTRIES : RESIZES).test(target.about)) return;
    const isSpread = program.code.at.get(offset).name.endsWith('WithSpread');
    const values = this.eyes.resized && !isSpread ? registers.slice(1).map((n) => f.R[n]) : null;
    const since = this.eyes.calls?.();
    f.resizes = { name: target.about, list: f.R[registers[0]], given: registers.length - 1, values, since };
  }
  spoil(f, program, offset) {
    const [generator, does, isObject] = [program.x[offset], program.y[offset], program.z[offset]];
    const v = isObject && f.acc instanceof Ref ? f.acc : OTHER;
    for (const register of program.lists.get(offset)) f.R[register] = v;
    if (does === 1) this.#suspend(f, f.R[generator]);
    if (does === 2) this.#resume(f);
  }

  #open(f, from) {
    if (this.#isAgain) return;
    const n = this.stretches++;
    if (n === this.way.length)
      for (const name of ['way', 'position', 'caller', 'site']) {
        const more = new Uint32Array(n * 2);
        more.set(this[name]);
        this[name] = more;
      }
    this.position[n] = from;
    this.caller[n] = f.caller;
    this.site[n] = f.site;
    Object.assign(f, { stretch: n, one: f.program.code.number, two: f.program.code.number, count: 0, path: [] });
    this.eyes.open?.(n, f);
  }
  #close(f) {
    if (f.stretch === NO_CALLER || this.#isAgain) return;
    const key = (f.one >>> 0) * 0x200000 + (f.two >>> 11);
    let way = this.#known.get(key);
    if (way === undefined) {
      const { code } = f.program;
      const offsets = this.#offsetsOf(f);
      way = this.ways.push({ code: code.number, first: f.stretch, count: 0, steps: f.count, offsets }) - 1;
      this.#known.set(key, way);
    }
    this.ways[way].count++;
    this.bytecodes += f.count;
    this.way[f.stretch] = way;
    this.eyes.close?.(f.stretch, way, f);
  }

  // V8 has said what a built-in function gave that makes a list longer or shorter.
  #resized(f) {
    const { name, list, given, values, since } = f.resizes;
    f.resizes = null;
    const before = this.#lengths.get(list?.id);
    if (list instanceof Ref) this.eyes.resized?.(name, list, before, given, f, values, since);
    if (before === undefined) return;
    const after = {
      push: () => (typeof f.acc === 'number' ? f.acc : before + given),
      unshift: () => (typeof f.acc === 'number' ? f.acc : before),
      reverse: () => before,
      sort: () => before,
      splice: () => (f.acc instanceof Ref ? before - Number(f.acc.about) + Math.max(given - 2, 0) : before),
    }[name];
    this.#lengths.set(list.id, after ? after() : Math.max(before - 1, 0));
  }

  #takeSnapshot() {
    this.#snapshots.push(this.#snapshot());
    this.#nextSnapshot = this.p + SNAPSHOT;
  }
  #snapshot() {
    const frames = this.#frames.map((f) => ({ ...f, R: [...f.R], path: [...f.path] }));
    const suspended = [...this.#suspended].map(([program, all]) => [program, new Map(all)]);
    const { p, steps } = this;
    return { p, steps, frames, ghosts: this.#ghosts, lengths: new Map(this.#lengths), suspended };
  }
  /** What is known where this stretch begins, for Shadow.begin(). Call it after run(). */
  stateAt(stretch) {
    const [state] = this.statesAt([stretch]);
    return state;
  }
  /** The same for several, in the order of the trace. No part of it is read again more than once. */
  *statesAt(stretches) {
    const now = this.#snapshot();
    const { steps, compared, decided, odd, eyes } = this;
    this.eyes = {};
    this.#isAgain = true;
    let isBegun = false;
    try {
      for (const stretch of stretches) {
        const position = this.position[stretch];
        const from = this.#snapshots.findLast(({ p }) => p <= position);
        if (!isBegun || from.p > this.p) this.#goTo(from);
        isBegun = true;
        this.run(position);
        yield this.#state(position);
      }
    } finally {
      this.#goTo(now);
      this.#isAgain = false;
      Object.assign(this, { steps, compared, decided, odd, eyes });
    }
  }
  /** The same for the beginning of the trace. Whoever reads other parts too meets the same objects in all of them. */
  get beginning() {
    const [objects, texts] = [this.#objects, this.#texts];
    return { position: 0, steps: 0, frames: [], suspended: [], ghosts: 0, lengths: new Map(), objects, texts };
  }
  #state(position) {
    const there = this.#snapshot();
    const named = ({ names }, R) => names.map((name, n) => [name, R[n]]).filter(([, v]) => v !== OTHER);
    const frames = there.frames.map(({ program, R, acc, next, last, ghosts, began }) => {
      const registers = named(program, R);
      const waits = last >= 0 && (program.flags[last] & WAITS) !== 0;
      return { code: program.code.number, registers, acc, next, last, waits, ghosts, began };
    });
    // Generators and async functions that wait: { code, generator: number of the object, registers }
    const suspended = there.suspended.flatMap(([program, all]) =>
      [...all].map(([generator, { R }]) => ({ code: program.code.number, generator, registers: named(program, R) })),
    );
    const { steps, ghosts, lengths } = there;
    return { position, steps, frames, suspended, ghosts, lengths, objects: this.#objects, texts: this.#texts };
  }
  #goTo({ p, steps, frames, ghosts, lengths, suspended }) {
    this.p = p;
    this.steps = steps;
    this.#frames = frames.map((f) => ({ ...f, R: [...f.R], path: [...f.path] }));
    this.#ghosts = ghosts;
    this.#lengths = new Map(lengths);
    this.#suspended = new Map(suspended.map(([program, all]) => [program, new Map(all)]));
  }

  // A generator or an async function stops, and later goes on in a new frame with the registers it had.
  // The bytecodes that a stretch ran, in their order.
  #offsetsOf({ path, program }) {
    const out = [];
    for (let n = 0; n < path.length; n += 2) {
      const [offset, ran] = [path[n], path[n + 1]];
      if (ran) out.push(...program.pieces[offset].offsets.slice(0, ran + 1));
      else out.push(offset);
    }
    return out;
  }
  #suspend(f, generator) {
    if (!this.#suspended.has(f.program)) this.#suspended.set(f.program, new Map());
    this.#suspended.get(f.program).set(generator instanceof Ref ? generator.id : f, { R: [...f.R], frame: f });
  }
  #resume(f) {
    const all = this.#suspended.get(f.program);
    if (!all?.size) return;
    // The one whose next() was called. Without such a call it is only certain when no other one waits.
    const asked = receiverOf(this.#frames.at(-2))?.id;
    if (!all.has(asked) && all.size > 1) return;
    const id = all.has(asked) ? asked : [...all.keys()][0];
    const { R, frame } = all.get(id);
    this.eyes.resume?.(f, frame);
    R.forEach((v, n) => {
      if (f.R[n] === OTHER) f.R[n] = v;
    });
    all.delete(id);
  }
}
