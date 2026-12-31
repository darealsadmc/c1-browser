// Runs a recording of V8 bytecodes (engine/v8/steps.h) again on paper: every value is known, and with it the
// calculation it came from.
//
// A node is { op, args, v }: `v` is what the value was, `op` and `args` how it was made. The leaves are
//   const              written in the code
//   cell               read from a place: args are the object and the key, `cell` names the place; `from` is what was
//   written there just before
//   reg                was in a variable already
//   call               what a built-in function returned; `name`, args are the receiver and the arguments
//   given              came from outside: a parameter no traced code passed, an error, an object that was just made
// cut() begins a new stretch: what was calculated before it counts as already there, so nodes never reach further
// back than that. It may be given a rule, { keeps(node, cell) }, for nodes that keep their history all the same, see
// src/kept-formulas.js.
import { spend } from './limit.js';
import './big-int-json.js';
import { accessorKey, GETS, SETS } from './accessors.js';
import { Unpacker } from './answers.js';
import { ByName } from './by-name.js';
import { INTRINSICS, outputsOf, row, ruleOf } from './bytecodes.js';
import { longTexts } from './long-texts.js';
import { Buffer } from './platform.js';
import { Inner, literalReader } from './literal-contents.js';
import { noteBook } from './node-notes.js';
import { patternOf } from './patterns.js';
import { numberLike } from './same-code.js';
import { callsAtOnce } from './named-functions.js';
import { COPY, copyOf, scopeKey } from './scope-copies.js';

export const MOST_PIECES = 512; // As kMostWords in engine/v8/steps.cc has it, for pieces of half a word
// How many pieces of 32 bits times 2, and 1 more for one below 0; then the pieces, the lowest first.
function bigIntIn(in_) {
  const head = in_.varint();
  if (head > MOST_PIECES * 2 + 1) throw new Error('the length of a BigInt: the trace cannot be read');
  let v = 0n;
  for (let n = 0n, count = BigInt(Math.floor(head / 2)); n < count; n++) v |= BigInt(in_.varint()) << (32n * n);
  return head % 2 ? -v : v;
}
export class Ref {
  constructor(id, what, about) {
    Object.assign(this, { id, what, about });
  }
}
export const OTHER = Symbol('not a value that is kept');
/** Stands for `object[key]` where the key is an object or a symbol: which name that is, a recording does not say. */
export const unnamedPlace = ({ id }, key) => `${id}.[${key instanceof Ref ? key.id : String(key)}]`;
// Whether a value is the one V8 had. The trace cuts long texts, but says how long they are.
export const isSame = (mine, v) =>
  Object.is(mine, v) ||
  (typeof mine === 'string' && v instanceof Ref && v.length === mine.length && mine.startsWith(v.about));
const SMALL = 2 ** 31; // Below that, numbers can be parted by their bits
const MOST_CELLS = 50_000; // Places that are known before the old ones are looked through
const MOST_PASSED = 50; // Entries of a list that apply() passes on
const MOST_HELD = 1000; // Entries of a list that is told as a whole
const MOST_WHOLE = 5000; // Entries that a built-in function reads at once, in all lists that lie in one another
const MOST_KEYED = 20_000; // Objects whose names are kept
const UNNUMBERED = 1.5e9; // Numbers of lists that have none in the trace, before those of src/scope-copies.js
const PURE =
  /^(imul|fromCharCode|fromCodePoint|charCodeAt|codePointAt|charAt|at|apply|call|abs|ceil|floor|round|trunc|sign|sqrt|pow|min|max|log|exp|sin|cos|tan|atan|atan2|clz32|fround|hypot|cbrt|log2|log10|String|Number|Boolean|parseInt|parseFloat|toString|valueOf|slice|substring|substr|indexOf|join|concat|bind|keys|isArray|from|get|has|hasOwn|hasOwnProperty|split)$/;

const number = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);
export const constant = (v) => ({ op: 'const', args: [], v });
// The name of the call that stands for `delete list[key]`. A method can be called `delete` as well.
export const DELETES = 'delete []';
export const TRIED = 'tried'; // An operation that threw, as a step
const primitive = (v) => v !== OTHER && !(v instanceof Ref);
export const isText = (v) => typeof v === 'string' || (v instanceof Ref && v.what === 'text');
const MOST_ALIKE = 6; // Levels of two calculations that are compared
const MOST_PARTS = 8; // Of a sum that is taken apart
const MOST_KEPT = 1024; // Letters of a text in the trace, which cuts the others off
const MOST_LETTERS = 16; // Of a piece that is read letter by letter
// How a DataView reads: how many bytes, and what makes the number out of them.
const BYTES = {
  getUint8: { size: 1 },
  getInt8: { size: 1, as: 'i8' },
  getUint16: { size: 2 },
  getInt16: { size: 2, as: 'i16' },
  getInt32: { size: 4 },
  getUint32: { size: 4, as: 'u32' },
};
const letterOf = (char) => ({
  op: 'call',
  args: [constant(undefined), char],
  callee: constant(OTHER),
  v: String.fromCharCode(char.v),
  name: 'fromCharCode',
  pure: true,
});
// The number of a letter that was made of one, or null. A letter has 16 bits, whatever it was made of.
const numberOf = (node) => {
  if (node.op !== 'call' || node.name !== 'fromCharCode' || node.args.length !== 2) return null;
  const [, made] = node.args;
  if (!/^(number|string)$/.test(typeof made.v)) return null;
  const isLetter = made.op === 'const' ? made.v === (made.v & 65535) : made.as === 'char' || fits(made, 'u16');
  if (isLetter) return made;
  return { op: '&', args: [made, constant(65535)], v: made.v & 65535 };
};
// How far one address is behind another, if that is so in every step: 2 for `(n + 1) * 2 + from` and `from + n * 2`.
const gap = (a, b) => {
  const [one, other] = [sumOf(a), sumOf(b)];
  const left = [...other.parts];
  for (const [node, times] of one.parts) {
    const n = left.findIndex(([is, by]) => by === times && isAlike(is, node));
    if (n < 0) return NaN;
    left.splice(n, 1);
  }
  return left.length ? NaN : other.more - one.more;
};
// A number as `parts` that are added up, each [node, how many times], and a constant `more`.
const sumOf = (whole) => {
  const parts = [];
  let more = 0;
  const todo = [[whole, 1]];
  while (todo.length) {
    const [node, times] = todo.pop();
    const { op, args } = node;
    const isWhole = (n) => n?.op === 'const' && Number.isInteger(n.v);
    const by = args.findIndex(isWhole);
    if (isWhole(node)) more += times * node.v;
    else if (
      args.length !== 2 ||
      args.some(({ v }) => typeof v !== 'number') ||
      parts.length + todo.length > MOST_PARTS
    )
      parts.push([node, times]);
    else if (op === '+') todo.push([args[0], times], [args[1], times]);
    else if (op === '-') todo.push([args[0], times], [args[1], -times]);
    else if (op === '*' && by >= 0) todo.push([args[1 - by], times * args[by].v]);
    else if (op === '<<' && by === 1 && args[1].v >= 0 && args[1].v < 8) todo.push([args[0], times * 2 ** args[1].v]);
    else parts.push([node, times]);
  }
  return { parts, more };
};
// Whether two nodes are the same calculation with the same places, such as `at * 2` that was worked out twice.
const isAlike = (a, b, depth = 0) => {
  if (a === b) return true;
  if (a.op !== b.op || !Object.is(a.v, b.v) || depth > MOST_ALIKE) return false;
  if (a.op === 'const') return true;
  if (a.op === 'reg') return a.code === b.code && a.name === b.name;
  // A text has no place in memory, and nothing changes it, so its length is the same each time.
  const isOfText = a.op === 'cell' && isText(a.args[0].v) && isText(b.args[0].v);
  if (a.op === 'cell' && !isOfText) return a.cell !== null && a.cell === b.cell;
  return (
    (isOfText || a.op in CALC) &&
    a.args.length === b.args.length &&
    a.args.every((arg, n) => isAlike(arg, b.args[n], depth + 1))
  );
};

// A function that uses nothing from outside is the same one each time, unless somebody keeps it to compare it.
const withoutMaking = (node) => (node.kind === 'closure' && node.args.length === 1 ? node.args[0] : node);

// How many entries splice() takes off the end of its list, if its arguments say so in every step: `length - n, n`, the
// same without the second one, `-n, n` or `-2`. Null for any other piece.
const countOfEnd = ([start, count, ...more], isLength) => {
  if (!start || more.length) return null;
  if (start.op === '-' && isLength(start.args[0]))
    return !count || isAlike(start.args[1], count) ? start.args[1] : null;
  if (start.op === 'neg') return count && isAlike(start.args[0], count) ? count : null;
  if (start.op !== 'const' || !Number.isInteger(start.v) || start.v >= 0) return null;
  return !count || (count.op === 'const' && count.v === -start.v) ? constant(-start.v) : null;
};

// How far from the end of its list a place is that is found from there, `length - 2` or `-2`, or undefined.
const fromEnd = (start, isLength) => {
  const { op, args = [], v } = start ?? {};
  if (op === 'const') return Number.isInteger(v) && v < 0 ? -v : undefined;
  if (op === 'neg' && args[0].op === 'const') return args[0].v;
  const isNumber = args[1]?.op === 'const' && typeof args[1].v === 'number';
  if (!isNumber || !isLength(args[0])) return undefined;
  return op === '-' ? args[1].v : op === '+' ? -args[1].v : undefined;
};
const MOST_MOVED = 16; // Entries that one call moves
const MOVES = /^(fill|reverse|shift|splice|unshift)$/;

export const TWO = {
  Add: '+',
  Add_StringConstant_Internalize: '+',
  Sub: '-',
  Mul: '*',
  Div: '/',
  Mod: '%',
  Exp: '**',
  BitwiseOr: '|',
  BitwiseXor: '^',
  BitwiseAnd: '&',
  ShiftLeft: '<<',
  ShiftRight: '>>',
  ShiftRightLogical: '>>>',
  TestEqual: '==',
  TestEqualStrict: '===',
  TestLessThan: '<',
  TestGreaterThan: '>',
  TestLessThanOrEqual: '<=',
  TestGreaterThanOrEqual: '>=',
  TestReferenceEqual: '===',
};
export const CALC = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '%': (a, b) => a % b,
  '**': (a, b) => a ** b,
  '|': (a, b) => a | b,
  '^': (a, b) => a ^ b,
  '&': (a, b) => a & b,
  '<<': (a, b) => a << b,
  '>>': (a, b) => a >> b,
  '>>>': (a, b) => a >>> b,
  '==': (a, b) => a == b,
  '!==': (a, b) => a !== b,
  '!=': (a, b) => a != b,
  '===': (a, b) => a === b,
  '<': (a, b) => a < b,
  '>': (a, b) => a > b,
  '<=': (a, b) => a <= b,
  '>=': (a, b) => a >= b,
  neg: (a) => -a,
  not: (a) => ~a,
  '!': (a) => !a,
  bool: (a) => !!a,
  number: (a) => Number(a),
  text: (a) => `${a}`,
  i8: (a) => (a << 24) >> 24,
  u8: (a) => a & 255,
  i16: (a) => (a << 16) >> 16,
  u16: (a) => a & 65535,
  i32: (a) => a | 0,
  u32: (a) => a >>> 0,
  clamped: (a) => Uint8ClampedArray.of(a)[0],
  f32: Math.fround,
  f64: Number,
  imul: Math.imul,
};
const WITH_BIG = /^([-+*/%|^&]|\*\*|<<|>>|neg|not)$/;
const MOST_BITS = 16384n; // Of a BigInt, as kMostWords in engine/v8/steps.cc has it. A longer one is not kept
const isTooBig = (v) => typeof v === 'bigint' && (v >> MOST_BITS !== 0n) && (v >> MOST_BITS !== -1n); // prettier-ignore
/**
 * What a calculation gives. V8 ends one that mixes a BigInt with a number with an error, and the recording goes on
 * behind that, so its result is not known. The same for one that would not fit into the trace.
 */
export function calculate(op, a, b) {
  if (typeof a !== 'bigint' && typeof b !== 'bigint') return CALC[op](a, b);
  if (op === 'number' || op === '>>>') return OTHER;
  if (!WITH_BIG.test(op) || (op === '+' && (typeof a === 'string' || typeof b === 'string'))) return CALC[op](a, b);
  if (b !== undefined && typeof a !== typeof b) return OTHER;
  if ((op === '**' || op === '<<') && b > MOST_BITS) return OTHER;
  if (op === '>>' && b < -MOST_BITS) return OTHER;
  try {
    const v = CALC[op](a, b);
    return isTooBig(v) ? OTHER : v;
  } catch {
    return OTHER; // `1n / 0n`
  }
}
// Whether two values are equal as far as it can be known here. V8 says the rest: `[] == ''` runs code, two BigInts look
// the same, and so do two texts that are only known up to a point.
export function equal(a, b, strict) {
  const isText = (v) => typeof v === 'string' || (v instanceof Ref && v.what === 'text');
  if (isText(a) && isText(b)) {
    if (isSame(a, b) || isSame(b, a)) return OTHER; // What was cut can differ
    const start = (v) => v.about ?? v.slice(0, 1024);
    return a instanceof Ref && b instanceof Ref && a.length === b.length && start(a) === start(b) ? OTHER : a === b;
  }
  if (a === OTHER && b === OTHER) return OTHER;
  const same = a === b;
  if (strict || same || (a instanceof Ref && b instanceof Ref)) return same;
  const nothing = (v) => v === null || v === undefined;
  return nothing(a) || nothing(b) ? false : OTHER;
}
export function typeOf(v) {
  if (v === OTHER) return OTHER;
  if (!(v instanceof Ref)) return typeof v;
  if (v.what === 'text') return 'string';
  return isCode(v) ? 'function' : 'object';
}
const falsy = (v) => (v instanceof Ref || v === OTHER ? false : !v);
// What a jump asks about the accumulator. Whether it jumps when the answer is yes or no does not matter here.
const QUESTIONS = {
  True: (a) => a,
  False: (a) => a,
  ToBooleanTrue: (a) => a,
  ToBooleanFalse: (a) => a,
  Null: (a) => is('===', a, null),
  NotNull: (a) => is('===', a, null),
  Undefined: (a) => is('===', a, undefined),
  NotUndefined: (a) => is('===', a, undefined),
  UndefinedOrNull: (a) => is('==', a, null),
  // V8 checks what next() gave. The browser's own iterators always give an object, so that is no question there.
  JSReceiver: (a) =>
    a.op === 'call' && a.name === 'next' && a.callee.v?.what === 'native'
      ? constant(true)
      : { op: 'isObject', args: [a], v: a.v instanceof Ref },
};
const is = (op, a, v) => ({ op, args: [a, constant(v)], v: a.v === v || (op === '==' && a.v === undefined) });

// What the name of a bytecode says, worked out once: a trace runs the same few bytecodes millions of times.
const ROW = Symbol('the registers it passes');
const LIST = Symbol('bytecodes by offset');
const HEAD = Symbol('a loop begins here');
const DOES = Symbol('what a bytecode does'); // A symbol, because src/same-code.js compares instructions as JSON
const doings = new Map();
function doingOf(name) {
  if (doings.has(name)) return doings.get(name);
  const smi = name.endsWith('Smi') && name.slice(0, -3) in TWO;
  const doing = {
    star: /^Star\d+$/.test(name) ? `r${name.slice(4)}` : null,
    two: TWO[smi ? name.slice(0, -3) : name] ?? null,
    smi,
    asks: name.startsWith('JumpIf') ? (QUESTIONS[name.slice(6).replace(/Constant$/, '')] ?? null) : null,
    isJumpIf: /^JumpIf(?!ForInDone)/.test(name),
    moves: /^(Jump|Switch)/.test(name),
    ends: /^(Return|SuspendGenerator|Throw|ReThrow)$/.test(name),
    // The same names as in ContextOf() of engine/v8/steps.cc. Where an eval can add variables, V8 looks them up by name
    // (LdaLookupContextSlot), and of these the trace names no context.
    hasContext: /^(Lda|Sta)(Immutable)?(Current)?ContextSlot/.test(name),
    loadsContext: /^Lda(Immutable)?(Current)?ContextSlot/.test(name),
    storesContext: /^Sta(Current)?ContextSlot/.test(name),
    isCurrent: /Current/.test(name),
  };
  doings.set(name, doing);
  return doing;
}
// JSON has no word for -0 and none for a BigInt. "-0x1f" is one below 0.
function constantOf(c) {
  if (typeof c?.number === 'string') return Number(c.number);
  if (typeof c?.bigint !== 'string') return c;
  return c.bigint.startsWith('-') ? -BigInt(c.bigint.slice(1)) : BigInt(c.bigint);
}
export function codesOf(records) {
  const codes = new Map();
  for (const { kind, fields: f } of records) {
    if (kind !== 'FunctionCode') continue;
    const { params, length, code, constants } = JSON.parse(f.value);
    const at = new Map(
      code.map(([offset, name, ...operands], n) => [
        offset,
        { offset, name, operands, next: code[n + 1]?.[0] ?? length, [DOES]: doingOf(name) },
      ]),
    );
    const heads = new Set(code.filter(([, name]) => name === 'JumpLoop').map((i) => i.at(-1)));
    const list = [];
    for (const i of at.values()) {
      list[i.offset] = i;
      i[HEAD] = heads.has(i.offset);
    }
    codes.set(f.object, {
      [LIST]: list,
      number: f.object,
      script: f.script,
      start: f.function,
      end: f.end,
      name: f.name,
      params,
      at,
      heads,
      constants: constants.map(constantOf),
    });
  }
  return codes;
}
/**
 * All steps in one piece. The records then are views of that piece, so a trace of 200 MB is in memory once, however
 * often this is asked.
 */
export function stepsOf(records) {
  const all = records.filter((r) => r.kind === 'Steps').map((r) => r.fields);
  if (!all.length) return Buffer.alloc(0);
  const [{ value: first }] = all;
  let end = first.byteOffset;
  const isOne = all.every(({ value: { buffer, byteOffset, length } }) => {
    const isNext = buffer === first.buffer && byteOffset === end;
    end += length;
    return isNext;
  });
  if (isOne) return Buffer.from(first.buffer, first.byteOffset, end - first.byteOffset);
  const whole = Buffer.concat(all.map(({ value }) => value));
  let at = 0;
  for (const fields of all) {
    const { length } = fields.value;
    fields.value = whole.subarray(at, at + length);
    at += length;
  }
  return whole;
}

export const isPureName = (name) => PURE.test(name) && !/^(apply|call)$/.test(name);
const isPure = (v) => v instanceof Ref && v.what === 'native' && isPureName(v.about);
// Whether a value can be called.
// What a script makes with `new` and only its methods can look into. The object says then which one it is.
export const makesCode = (v) => v instanceof Ref && v.what === 'native' && /^(eval|\w*Function)$/.test(v.about);
const COLLECTIONS = new Set(['Map', 'WeakMap', 'Set', 'WeakSet']);
// Whether a value is a text whatever its inputs are.
function isSurelyText(node) {
  if (node.op === 'const') return typeof node.v === 'string';
  if (node.op === '+') return node.args.some(isSurelyText);
  return (
    /^(text|typeof)$/.test(node.op) || (node.op === 'call' && /^(String|fromCharCode|fromCodePoint)$/.test(node.name))
  );
}
export const isCode = (v) => v instanceof Ref && /^(function|native|bound)$/.test(v.what);

// Watches nothing by itself. `eyes` may have:
//   at(step, frame, instruction)             every bytecode
//   touch(object, key)                       an object is about to be read or written
//   runsWith(generators, v)                  which runs of a function can go on with this value, when several wait
//   oneOf(nodes)                             a node for what is one of these, `isOpen` when they have other values
//   isShared(v)                              whether this object can change without a write that is seen, so that
//                                            nothing that was read there before counts
//   isAsked(v)                               whether this object is the browser's, so that each read of a field that
//                                            the script did not write is a reading of its own
//   makesCode(nodes)                         these texts become code now
//   empty(length)                            the last entry of a list without any was taken
//   onlyFor(node)                            what comes out now holds for this value only: which argument was read, or
//                                            how many entries were taken
//   load(node, object, key)                  what a read gave, also when it was known already
//   isOwnList(v)                             whether what goes on now made this list, and nobody else has it
//   write(cell, node, object, key, was)      `cell` is null for a place that has no name, `was` the length of a
//                                            list that gets shorter with it
//   surprise(object, key, v, isNew)          V8 read `v` there, and it is not what was written last. `isNew`: nobody
//                                            was seen writing there
//   lost(name, node)                         something was written into a variable, and nobody knows into which one.
//                                            `node`: what was, if that can be the property of an object
//   put(frame, name, node)                   a variable of a function
//   aged(node, was)                          one that was written in an earlier step is read: `node` stands for `was`
//   branch(node, answer, frame, instruction)
//   folded(node, a, b)                       the constant that came out of a calculation with two others
//   pick(node, frame, instruction)           a switch with a jump table
//   asked(node)                              `key in object`
//   takes(nodes)                             what a built-in function gets, before it runs: it can read all of it, and
//                                            no bytecode says so
//   call(node, frame                         a function whose code is not in the recording, or one that counts as
//   outside
//   outside(call, code, site)                asked when a function of the script begins: is it something the VM
//   calls, and no part of it?
//   caught(frame)                            an error arrived in this function
//   head(frame, offset)                      the beginning of a round of a loop
//   enter(frame, caller, passed), leave(frame, caller)
//   everyRead                                 set for one node for each way to a place, not only for each place
//   glanced(frame, range)                    a function that enter() gave a `text`, its result, was passed over
// Objects or texts by the numbers that V8 gave them one after another. `isKept`: the first one with a number stays.
const numbered = (list = [], isKept = false) => ({
  get: (id) => list[id],
  set(id, v) {
    if (!isKept || list[id] === undefined) list[id] = v;
  },
});
// The same length once more. How long the list is hangs on `low`, so it is worked out again.
const withLow = (node, low) => ({ ...node, low, exact: undefined });
// Whether the place that is read can be another one the next time.
const isLookedFor = (object, key) => object.op !== 'const' || key.op !== 'const';
// Whether a place was found by another object or another key than these. Two constants are the same one.
const isOtherWay = (was, ...now) =>
  was.some((node, n) => node !== now[n] && !(node.op === 'const' && now[n].op === 'const'));
// Where in the code a function is right now.
const siteOf = ({ code, last }) => `${code.number}:${last?.offset}`;
const isFunctionOf = (node, { script, start }) => {
  const v = node?.itself ?? node?.v;
  return v instanceof Ref && v.what === 'function' && v.about === `${script}:${start}`;
};

export class Shadow {
  steps = 0;
  skipped = 0; // Those of functions that were left out
  compared = 0; // Results that both V8 and this gave: all of them when the recording has every value
  unhandled = new Map(); // Bytecodes that neither this file nor src/bytecodes.js knows, and how often they ran
  unwatched = new Map(); // Functions of the page that ran without a step in the trace, as script:start, and how often
  odd = 0; // Results that came out differently here. More than none means that something is not understood.
  #codes;
  #eyes;
  #frames = [];
  #objects = numbered();
  #texts = numbered();
  #words = new Map();
  #long; // Texts of the script, for those that the steps have only the beginning of
  // Place -> { node, epoch, at }, without `node` when it is only known what was there: { v, epoch }. `at`: the step.
  #cells = new Map();
  #spoiled = new Map(); // Number of an object -> the step in which V8 wrote into it, and nobody knows what
  #rewritten = new Map(); // The same for a function of the language: the values are known, but not where they are from
  #sweepAt = MOST_CELLS;
  #aside = []; // Stretches that go on later: { epoch, keep }
  #lengths = new Map(); // Of arrays, by their number
  #literals = new Map(); // Number of an object -> puts the constants of its literal behind a field that is written
  #sized = new Map(); // Number of an object -> when its length was written last
  #stacks = new Set(); // Numbers of the lists that were made empty before an instruction ran: none that came in
  #reached = new Map(); // Number of a list -> the places that were written since anybody asked how long it is
  texts = new Set(); // Places in the code that count up what can be a text, see src/unproven-numbers.js
  #epoch = 0;
  #epochs = 0;
  #worked = new Set(); // Numbers of objects that a function of the language made of what can be something else
  #newest = 0; // The highest number an object had so far
  // V8 says that a function has ended when it sees another one that is not deeper on the machine's stack. A built-in
  // that calls back from deeper inside, such as JSON.stringify, makes it look as if one callback ran the next. These
  // are the ones above the function on top that were ended here already, and that V8 still counts.
  #ghosts = 0;
  #serial = 0;
  #deleted = -1; // The step in which something was taken out of an object last
  #privates = new Map(); // The key of a private field, or the place of a variable that holds it -> its name here
  #fields = new Map(); // Name of a private field -> the places in the code that make one
  #byName; // Finds variables that V8 looks up by their name, null where nothing writes one that way
  #keep = null;
  #rounds = false;
  // What src/decoders.js found. Functions that only turn constants into texts are left out, and what they give is a
  // constant like any other: position of a call -> { to, gone, texts, steps }.
  calls = new Map();
  definitions = []; // Where the recording describes objects and texts, which must not be left out
  defined = []; // The same positions, as they were met
  position = 0; // Where the record that is read now begins
  #length = 0; // Of all records
  next = 0; // Where run() goes on, if it stopped before the end
  #gone = 0; // Functions that end in the next record and were left out
  lists = new Set(); // Arrays of constants, by number
  #maps = new Set(); // Those that a script made empty, by number
  #paged; // { page: the object that `globalThis` is, names: its variables that were used as its fields }
  #accessors = new Map(); // `7.\0get v` -> the function that runs when v of object 7 is read, and the same for `set`
  // For VMs: all ways to read a letter of a text become one, since a program can be kept in one, and every read says
  // how its own address was found.
  precise = false;
  isInLiteral = false; // What is written now stands in a literal and was there when it was made
  remembered = null; // Lists that keep what was decoded from the program, see src/remembered.js
  own = null; // And what the script gives names to and never changes is a constant, see src/own-constants.js
  unseen = new Set(); // Values that stood in a place which held another one, and nobody was seen writing them
  results = new Set(); // Variables of the page that a VM wrote while it ran: no constants, although it wrote them once
  answers = new Map(); // Questions with only one answer, "object property" -> true or false

  // `like`: functions of another recording of the same code, whose numbers these get.
  constructor(records, eyes = {}, like = null) {
    this.#codes = like ? numberLike(codesOf(records), like) : codesOf(records);
    this.#eyes = eyes;
    this.#literalsOf = literalReader(records);
    this.#long = longTexts(records);
    if (!pagedIn.has(records)) pagedIn.set(records, { page: null, names: new Set() });
    this.#paged = pagedIn.get(records);
    const isByName = [...this.#codes.values()].some((c) =>
      [...c.at.values()].some((i) => /^(StaLookup|LdaLookupContext|LdaLookup)Slot/.test(i.name)),
    );
    this.#byName = isByName ? new ByName(records, isSame) : null;
  }
  // Whether the formulas become code, and not a picture of where values come from. Then each new object has to be told
  // from those that were there before.
  get #isForCode() {
    return !!this.#eyes.isNew;
  }
  get codes() {
    return this.#codes;
  }
  get frames() {
    return this.#frames;
  }
  /** The highest number an object had so far: they count up in the order V8 meets them. */
  get newest() {
    return this.#newest;
  }
  cut(keep = null) {
    this.#epoch = ++this.#epochs;
    this.#keep = keep;
    if (this.#cells.size > this.#sweepAt) this.#sweep();
  }
  // For a new round of a loop in the function that runs now: only this function and those it calls forget what was
  // calculated before. Its caller goes on where it was.
  cutRound() {
    this.#rounds = true;
    this.#frames.at(-1).since = this.#epoch = ++this.#epochs;
    if (this.#cells.size > this.#sweepAt) this.#sweep();
  }
  // What a call that stays one did to an object is no part of the formulas behind it: they read what is there then.
  get #written() {
    return this.#frames.at(-1)?.outside ? -1 : this.#epoch;
  }
  #isOld(held) {
    if (this.#rounds) return held.epoch < this.#frames.at(-1).since;
    return held.epoch !== this.#epoch;
  }
  // Forgets how the values of earlier stretches were calculated. A read makes a new node of them anyway. Of lists the
  // values stay, since apply() passes them on, and nothing shows that it reads them.
  #sweep() {
    const since = this.#frames[0]?.since ?? 0; // The function on top of the script's is never older than its callers
    const isNeeded = ({ node, epoch }) => {
      if (this.#rounds ? epoch >= since : epoch === this.#epoch || this.#keep?.keeps(node)) return true;
      return this.#aside.some((a) => a.epoch === epoch || a.keep?.keeps(node));
    };
    for (const [cell, held] of this.#cells) {
      if (!held.node || isNeeded(held)) continue;
      const [list, key] = cell.split('.', 2);
      const isKept = this.#lengths.has(Number(list)) && Number(key) < MOST_PASSED;
      if (isKept || this.#keys.has(Number(list))) this.#cells.set(cell, { v: held.node.v, epoch: -1, at: held.at });
      else this.#cells.delete(cell);
    }
    this.#sweepAt = Math.max(MOST_CELLS, this.#cells.size * 2);
  }
  // For what runs in the middle of a stretch and is cut on its own: what was calculated before goes on after it.
  setAside() {
    const [epoch, keep] = [this.#epoch, this.#keep];
    this.#aside.push({ epoch, keep });
    return () => {
      this.#aside.pop();
      this.#epoch = epoch;
      this.#keep = keep;
    };
  }

  // Begins in the middle of a recording, with what StepCheck.stateAt() gives. What was calculated before counts as
  // already there, as after cut(), and what was known of another part is forgotten. Then call run() with its
  // position.
  begin({ frames, suspended, ghosts, lengths, objects, texts }) {
    this.#cells.clear();
    this.#suspended.clear();
    this.#aside = [];
    this.#gone = 0;
    // Shared with the check, which has read everything already.
    this.#objects = numbered(objects, true);
    this.#texts = numbered(texts, true);
    this.#lengths = new Map(lengths);
    this.#ghosts = ghosts;
    this.#epoch = ++this.#epochs;
    for (const { code, generator, registers } of suspended) {
      const held = registers.map(([name, v]) => [name, { node: this.#given(v, 'before'), epoch: -1 }]);
      if (!this.#suspended.has(code)) this.#suspended.set(code, new Map());
      this.#suspended.get(code).set(typeof generator === 'number' ? generator : ++this.#serial, new Map(held));
    }
    this.#frames = frames.map(({ code: number, registers, acc, next, last, waits, ghosts: above, began }) => {
      const code = this.#codes.get(number);
      const i = code.at.get(last) ?? null;
      const regs = new Map(registers.map(([name, v]) => [name, { node: constant(v), epoch: -1 }]));
      const given = this.#given(acc, 'before');
      const pending = waits ? (v) => this.#given(v, i.name) : null;
      // Nobody saw the call, nor how many scopes of its own are around what runs there.
      const old = { outside: false, id: began, given: [], passed: [], inner: NaN, newest: this.#newest, since: 0 };
      return { ...old, code, regs, acc: given, next, last: i, pending, ghosts: above };
    });
    return this;
  }

  // How far run() is, for a person.
  get where() {
    const part = this.position / (this.#length || 1);
    return { text: `step ${this.steps} of the trace, ${Math.floor(part * 100)} % of it`, part };
  }
  run(bytes, until = Infinity, from = 0) {
    this.#length = bytes.length;
    const in_ = new Unpacker(bytes);
    in_.goTo(from);
    let gone = from === this.next ? this.#gone : 0;
    while (!in_.done && this.steps - this.skipped < until) {
      this.position = in_.at;
      const head = in_.varint();
      const kind = head & 3;
      const rest = (head < SMALL ? head >> 2 : Math.floor(head / 4)) - (kind === 1 || kind === 2 ? gone : 0);
      if (kind === 0) {
        gone = 0;
        this.#step(in_, number(rest < SMALL ? rest >> 1 : Math.floor(rest / 2)), rest % 2 === 1);
        continue;
      }
      const skipped = kind === 1 ? this.calls.get(this.position) : undefined;
      if (kind !== 3) gone = 0;
      if (skipped) {
        if (rest) this.#leave(rest);
        this.#endFinished();
        this.#skip(in_, skipped);
        gone = skipped.gone;
      } else if (kind === 3) {
        this.defined.push(this.position);
        this.#define(in_);
      } else if (kind === 1) {
        const { text, code } = this.#enter(in_, rest);
        if (text === undefined) continue;
        const frame = this.#frames.pop();
        this.#ghosts = frame.ghosts;
        const range = { from: this.position, text, ...this.#glance(in_, code) };
        this.#skip(in_, { ...range, steps: 0 });
        gone = range.gone;
        this.#eyes.glanced(frame, range);
      } else if (rest) this.#leave(rest);
    }
    this.next = in_.at;
    this.#gone = gone;
    return this;
  }

  // Passes a function without following what it calculates, for one whose result is known. Gives where it ended, how
  // many functions V8 says have ended there, and whether it is a ghost from then on.
  #glance(in_, code) {
    const running = [{ code, next: 0 }];
    const before = this.steps;
    for (;;) {
      const to = in_.at;
      if (in_.done) return { to, gone: running.length, steps: this.steps - before }; // The recording ends in here
      const head = in_.varint();
      const rest = Math.floor(head / 4);
      const kind = head % 4;
      if (kind === 3) {
        this.defined.push(to);
        this.#define(in_);
        continue;
      }
      if (kind === 1 || kind === 2) {
        if (rest >= running.length) return { to, gone: running.length, steps: this.steps - before };
        const [{ last }] = running;
        if (kind === 1 && running.length - rest === 1 && last?.[DOES].ends)
          return { to, gone: rest, isGhost: true, steps: this.steps - before };
        running.length -= rest;
        if (kind === 2) continue;
        running.push({ code: this.#codeOf(in_), next: 0 });
        for (let n = in_.varint(); n; n--) this.#value(in_);
        continue;
      }
      const f = running.at(-1);
      const moved = number(Math.floor(rest / 2));
      if (rest % 2) this.#value(in_);
      const i = f.code.at.get(f.next + moved);
      if (!i) throw this.#noBytecode(f.next + moved, f.code);
      f.next = i.next;
      f.last = i;
      this.steps++;
      spend();
      if (i[DOES].hasContext) in_.varint();
    }
  }
  #skip(in_, { to, text, steps, list, isGhost }) {
    if (isGhost) this.#ghosts++;
    const end = Math.min(to, in_.length); // A part of a trace can end in there
    for (let n = after(this.definitions, this.position); this.definitions[n] < end; n++) {
      in_.goTo(this.definitions[n]);
      in_.varint();
      this.#define(in_);
    }
    in_.goTo(end);
    this.steps += steps;
    this.skipped += steps;
    const caller = this.#frames.at(-1);
    if (!caller) return;
    caller.entered = true;
    caller.returned = list ? this.#handed(caller.call, this.#objects.get(list.id)) : constant(text);
  }
  // What a function gave that was left out and does nothing but hand out lists, such as pages of a program.
  #handed({ callee, receiver, args, name }, v) {
    const about = callee.v instanceof Ref ? callee.v.about : '';
    return {
      op: 'call',
      args: [receiver, ...args],
      callee,
      v,
      name: name || about,
      pure: true,
      serial: ++this.#serial,
    };
  }
  #define(in_) {
    const text = in_.varint();
    const id = in_.varint();
    const chars = () => {
      const count = in_.varint();
      if (count > MOST_KEPT) throw this.#damaged('the length of a text');
      const units = Array.from({ length: count }, () => in_.varint());
      return String.fromCharCode.apply(null, units);
    };
    if (text) {
      const length = in_.varint();
      const here = chars();
      // One that is not here whole must not be calculated with.
      const whole = here.length === length ? here : this.#long.whole(here, length);
      this.#texts.set(id, whole ?? Object.assign(new Ref(id, 'text', here), { length }));
      return;
    }
    const [what, about] = [this.#once(in_), this.#once(in_)];
    this.#objects.set(id, new Ref(id, what, about));
    this.#newest = Math.max(this.#newest, id);
    if (what !== 'Array') return;
    if (Number.isNaN(Number(about))) throw this.#damaged('the length of a list');
    this.#lengths.set(id, Number(about));
  }
  // What V8 never writes. Everything behind such a place would be made up.
  #damaged(what) {
    return new Error(`${what}, at step ${this.steps}: the trace cannot be read`);
  }
  #noBytecode(offset, { name }) {
    return this.#damaged(`No bytecode at ${offset} of ${name || 'a function'}`);
  }
  // Millions of objects have the same few names, so each name is kept once.
  #once(in_) {
    const text = in_.text().toString('latin1');
    if (!this.#words.has(text) && this.#words.size < 10_000) this.#words.set(text, text);
    return this.#words.get(text) ?? text;
  }
  #value(in_) {
    switch (in_.varint()) {
      case 0:
        return undefined;
      case 1:
        return null;
      case 2:
        return false;
      case 3:
        return true;
      case 4:
        return number(in_.varint());
      case 5: {
        const b = new DataView(new ArrayBuffer(8));
        b.setUint32(0, in_.varint());
        b.setUint32(4, in_.varint());
        return b.getFloat64(0);
      }
      case 6:
        return this.#texts.get(in_.varint());
      case 7:
        return this.#objects.get(in_.varint());
      case 8:
        return bigIntIn(in_);
      default:
        return OTHER;
    }
  }
  #given(v, what) {
    spend();
    return { op: 'given', args: [], v, what, serial: ++this.#serial };
  }

  // The same for what came to be just now. If it is an object, the program has no name for it.
  #madeOf(v, what) {
    return Object.assign(this.#given(v, what), { isMade: true });
  }

  #codeOf(in_) {
    const code = this.#codes.get(in_.varint());
    if (!code) throw this.#damaged('A function without its bytecodes');
    return code;
  }
  #enter(in_, ended) {
    if (ended) this.#leave(ended);
    this.#endFinished();
    const code = this.#codeOf(in_);
    const count = in_.varint();
    if (count > in_.length) throw this.#damaged('how much a function was given');
    const values = Array.from({ length: count }, () => this.#value(in_));
    const { call } = this.#frames.at(-1) ?? {};
    if (call?.parents) call.callee = call.parents.find((node) => isFunctionOf(node, code)) ?? call.callee;
    const passed = this.#toAccessor(this.#frames.at(-1), values) ?? this.#passed(this.#frames.at(-1), code, values);
    passed.forEach((node, n) => this.#isSeen(node, values[n]));
    const caller = this.#frames.at(-1);
    const frame = {
      code,
      outside: !!caller?.outside || !!(caller?.call && this.#eyes.outside?.(caller.call, code, siteOf(caller))),
      regs: new Map(),
      acc: constant(undefined),
      next: 0,
      last: null,
      pending: null,
      id: this.position, // Of its call in the trace: the same for every walk that comes by here
      given: this.#allGiven(values, passed),
      passed,
      formals: values.length, // `this` and the parameters that have a name
      itself: this.#calledBy(caller, code),
      newest: this.#newest,
      since: caller?.since ?? 0,
      ghosts: this.#ghosts,
      from: this.#calleeOf(caller, code),
      foundAt: this.#epoch,
      inner: 0, // How many scopes of its own are around what runs now
    };
    this.#ghosts = 0;
    if (caller) caller.entered = true;
    this.#frames.push(frame);
    this.#eyes.enter?.(frame, caller, passed);
    const built = this.#builtBy(caller, values[0]);
    frame.built = built;
    values.forEach((v, n) => {
      const node =
        !n && built
          ? built
          : passed[n] && isSame(passed[n].v, v)
            ? passed[n]
            : v instanceof Ref || v === undefined
              ? constant(v)
              : passed[n]?.isOpen
                ? { ...passed[n], v }
                : this.#given(v, `parameter ${n}`);
      this.#put(frame, n ? `a${n - 1}` : '<this>', node);
    });
    return frame;
  }
  // The new object that a constructor of the script gets as `this`. Only for eyes that ask for it.
  #builtBy(caller, v) {
    const { call } = caller ?? {};
    if (call?.name !== 'new' || call.built || !(v instanceof Ref) || !this.#eyes.isNew?.(v)) return null;
    if (call.callee.v?.what !== 'function') return null;
    call.built = this.#made(caller, { name: 'fresh', kind: 'instance', args: [], by: call.callee.v.id }, v);
    return call.built;
  }
  // `this` and every argument, also those without a parameter, which only the caller shows.
  #allGiven(values, passed) {
    const at = (n) => (n < values.length ? values[n] : passed[n] ? passed[n].v : OTHER);
    return Array.from({ length: Math.max(values.length, passed.length) }, (_, n) => at(n));
  }
  // What `object.key` and `object.key = value` give to an accessor of the script, or null if this is none. A trap of a
  // Proxy or a key that is made to a text has another `this`.
  #toAccessor(caller, values) {
    const { last, set } = caller ?? {};
    if (!set || set.by !== last || values.length > 1 + set.args.length) return null;
    if (!this.#isForCode && values.length < 2) return null;
    return set.object.v instanceof Ref && isSame(set.object.v, values[0]) ? [set.object, ...set.args] : null;
  }
  // What the caller gave, when the caller is known: receiver first. When it gave a list to be spread, that is `list`,
  // and its entries begin at `at`.
  #passed(caller, code, values) {
    const call = caller?.call;
    if (!call) return [];
    const is = (node) => isFunctionOf(node, code);
    if (is(call.callee) && !call.isSpread) return [call.receiver, ...call.args];
    const { name } = call;
    const listed = (list, ...before) => {
      const { id } = list?.v ?? {};
      if (id === undefined) return before;
      const passed = [...before, ...this.entriesOf(list)];
      // What nobody wrote into a list that came from outside shows in what the function got of it.
      const end = list.v.what === 'Array' ? (this.lengthOf(list.v) ?? Infinity) : 0;
      for (let n = 0; n < end && before.length + n < values.length; n++)
        passed[before.length + n] ??= this.#load(list, constant(n), values[before.length + n]);
      return Object.assign(passed, { list, at: before.length });
    };
    // The last of several arguments can be a list of all others.
    const inTurn = (before, args) =>
      call.isSpread ? listed(args.at(-1), ...before, ...args.slice(0, -1)) : [...before, ...args];
    if (call.callee.v instanceof Ref && call.callee.v.what === 'bound') {
      const [target, bound = 0] = call.callee.v.about.split('+');
      // What was bound, `this` first, is known if the same instruction did it.
      const made = this.#bound.get(call.callee.v.id);
      const own = made?.epoch === this.#epoch ? made.args : [];
      const before = Array.from({ length: 1 + Number(bound) }, (_, n) => own[n]);
      if (target === `${code.script}:${code.start}`) return inTurn(before, call.args);
    }
    // Through a built-in that passes a list or its own arguments on.
    if (is(call.callee)) return inTurn([call.receiver], call.args);
    if (name === 'apply' && is(call.receiver)) return listed(call.args[1], call.args[0]);
    if (name === 'apply' && is(call.args[0])) return listed(call.args[2], call.args[1]);
    if (name === 'call' && is(call.receiver)) return inTurn([], call.args);
    if (GOES_OVER.test(name) && call.callee.v?.what === 'native' && is(call.args[0]))
      return this.#entryFor(call, values);
    return [];
  }
  // `list.map(f)` calls f with each entry, its number and the list. Which entry it is shows in what f got. Only before
  // the program: what an instruction hands to such a function stays in one piece, see src/made-functions.js.
  #entryFor(call, values) {
    if (this.#eyes.isInStep?.()) return [];
    const { receiver: list, args } = call;
    const n = (call.entry = (call.entry ?? -1) + 1);
    const held = list?.v?.what === 'Array' && this.heldAt(list.v.id, n);
    if (!held || held.isOver || values.length < 2 || !isSame(held.v, values[1])) return [];
    return [args[1] ?? constant(undefined), this.#load(list, constant(n), values[1]), constant(n), list];
  }
  // The function itself, which its own code reads when it calls itself by its name. Undefined if nobody saw which one.
  #calledBy(caller, code) {
    const callee = this.#calleeOf(caller, code);
    return callee?.itself ?? callee?.v;
  }
  #calleeOf({ call } = {}, code) {
    const passes = call && /^(call|apply)$/.test(call.name);
    const callees = passes ? [call.callee, call.receiver, call.args[0]] : [call?.callee];
    return callees.find((node) => isFunctionOf(node, code));
  }
  // Another function begins. One that has run its last bytecode did not call it.
  #endFinished() {
    const top = this.#frames.at(-1);
    if (!top?.last?.[DOES].ends) return;
    top.isGhost = true;
    const above = this.#ghosts;
    this.#leave(above + 1);
    this.#ghosts = top.ghosts + 1 + above;
  }
  /** An object of the recording, by its number. */
  object(id) {
    return this.#objects.get(id);
  }
  #heldNow(id, key) {
    const held = this.#cells.get(`${id}.${key}`);
    if (!held || (this.#spoiled.size && held.at <= this.#spoiled.get(id))) return undefined;
    const isOver = held.node && this.#rewritten.size && held.at < this.#rewritten.get(id);
    return isOver ? { v: held.node.v, epoch: -1, at: held.at, isOver } : held;
  }
  /** The value that a place of an object holds now: { v }, or undefined if nobody saw one. */
  heldAt(id, key) {
    const held = this.#heldNow(id, key);
    return held?.node ?? held;
  }
  /** What a place of an object holds now, as a read of it, or null. */
  peek(id, key) {
    const object = this.#objects.get(id);
    const cell = `${id}.${key}`;
    const held = this.#heldNow(id, key);
    if (!object || !held) return null;
    const v = held.node ? held.node.v : held.v;
    const from = held.node && !this.#isOld(held) ? held.node : undefined;
    return { op: 'cell', args: [constant(object), constant(key)], v, cell, from, serial: ++this.#serial };
  }
  // What apply() reads out of a list.
  #heldIn(list, n) {
    const cell = `${list.v.id}.${n}`;
    const held = this.#heldNow(list.v.id, n);
    if (!held || (held.node && (!this.#isOld(held) || this.#keep?.keeps(held.node)))) return held?.node;
    const v = held.node ? held.node.v : held.v;
    return { op: 'cell', args: [list, constant(n)], v, cell, serial: ++this.#serial };
  }
  #leave(count) {
    let gone;
    for (let n = 0; n < count && this.#frames.length; n++) {
      if (this.#ghosts) {
        this.#ghosts--;
        continue;
      }
      gone = this.#frames.pop();
      this.#ghosts = gone.ghosts;
      // It ended in the middle of something: that threw.
      if (!/^(Return|SuspendGenerator|Throw|ReThrow)$/.test(gone.last?.name)) this.#fails(gone);
      this.#eyes.leave?.(gone, this.#frames.at(-1));
    }
    if (!gone) return;
    const top = this.#frames.at(-1);
    // A loop in the constructor has made a stretch of its own: from there on the new object is in a variable.
    const built = top?.call?.built;
    if (built && built === gone.built) top.call.built = this.#get(gone, '<this>');
    // What a generator gives when it stops is what the call gives.
    const gave = /^(Return|SuspendGenerator)$/.test(gone?.last?.name);
    if (top) top.returned = gave && gone.outside === top.outside ? gone.acc : undefined;
  }

  #step(in_, moved, hasValue) {
    const f = this.#frames.at(-1);
    if (!f) throw new Error('A step outside any function');
    const v = hasValue ? this.#value(in_) : undefined;
    const offset = f.next + moved;
    this.#finish(f, hasValue, v, offset);
    const i = f.code[LIST][offset];
    if (!i) throw this.#noBytecode(offset, f.code);
    this.steps++;
    spend();
    f.last = i;
    f.next = i.next;
    this.#eyes.at?.(this.steps, f, i);
    if (i[HEAD]) this.#eyes.head?.(f, offset);
    f.was = f.acc;
    this.#execute(f, i, i[DOES].hasContext ? in_.varint() : 0);
  }
  // What the last bytecode of this function gave is known now.
  #finish(f, hasValue, v, offset) {
    const { pending } = f;
    f.pending = null;
    if (f.over) this.#namesAreOver(f, offset);
    if (f.last && this.#isCaught(f, offset)) {
      this.#fails(f);
      f.call = null;
      // Behind `throw x` it is no question whether something was thrown, and it is known what.
      const { node: by, isStep } = this.#thrown;
      if (isStep) by.v = v;
      f.acc = by && isSame(by.v, v) ? by : this.#madeOf(v, 'error');
      this.#eyes.caught?.(f, !!by && !isStep, by);
    } else if (f.parents && f.last.name.startsWith('JumpIfTrue')) {
      if (offset !== f.next) this.#builds(f);
      f.parents = null;
    } else if (pending) {
      f.acc = pending(hasValue ? v : undefined);
      f.call = null;
    } else if (hasValue) {
      this.#isSeen(f.acc, v);
      const same = isSame(f.acc.v, v);
      // The trace has only the beginning of a long text, and now it is known whole.
      if (same && typeof f.acc.v === 'string' && v instanceof Ref) this.#texts.set(v.id, f.acc.v);
      if (f.last && v !== OTHER && f.acc.v !== OTHER) {
        this.compared++;
        if (!same) this.odd++;
      }
      const known = f.acc.v === OTHER && f.acc.args.length && !['cell', 'call'].includes(f.acc.op);
      if (!same) f.acc = known ? { ...f.acc, v } : this.#given(v, f.last?.name);
    }
    f.returned = undefined;
    f.failed = null;
    f.entered = false;
    // V8 ran a short store itself, right after the bytecode before it.
    const between = this.#between(f, offset);
    if (between) this.#put(f, between, f.acc);
  }
  // An operation that fails is a step of the program like a call, and what it gives is the error. When a function that
  // it ran threw, that is known already.
  #fails(f) {
    if (this.#thrown?.step === this.steps && this.#thrown.outside === f.outside) return;
    const isLeft = f.entered && !this.#isForCode; // Without a program nobody asks which call it was
    let node = isLeft ? null : f.failed?.();
    if (this.#isForCode) {
      node ??= this.#operation(f);
      if (node && (node.op !== 'call' || node.pure)) node = this.#accessed(f, TRIED, [node], OTHER);
    } else node = null;
    this.#thrown = { node, step: this.steps, outside: f.outside, isStep: !!node };
  }
  // What the last bytecode did, or null if there is no formula for that.
  #operation(f) {
    const { name, operands: o, [DOES]: does } = f.last;
    const { was, acc } = f;
    if (does.two || (acc !== was && /^(Inc|Dec|Negate|BitwiseNot|To(Number|Numeric))$/.test(name))) return acc;
    if (/^To(Name|String)$/.test(name)) return { op: 'text', args: [was], v: OTHER };
    const read = (object, key) =>
      this.#eyes.isAccess?.(object)
        ? this.#accessed(f, GETS, [object, key], OTHER)
        : { op: 'cell', args: [object, key], v: OTHER, serial: ++this.#serial };
    if (name === 'GetNamedProperty') return read(this.#get(f, o[0]), constant(f.code.constants[o[1]]));
    if (name === 'GetKeyedProperty') return read(this.#get(f, o[0]), this.#keyOf(was));
    if (name === 'LdaGlobal') return { op: 'global', args: [], v: OTHER, name: f.code.constants[o[0]] };
    if (name === 'TestIn' || name === 'TestInstanceOf')
      return { op: name === 'TestIn' ? 'in' : 'instanceof', args: [this.#get(f, o[0]), was], v: OTHER };
    const made = {
      Construct: () => ({ name: 'new', callee: f.call.callee, args: f.call.args }),
      GetIterator: () => ({ name: 'fresh', kind: 'iterator', args: [this.#get(f, o[0])] }),
      CreateArrayFromIterable: () => ({ name: 'fresh', kind: 'list', args: [spread(was)] }),
    }[name]?.();
    return made ? this.#made(f, made, OTHER) : null;
  }
  // Gives the register that it stored into.
  #between(f, offset) {
    if (offset === f.next || f.last?.[DOES].moves) return null;
    const i = f.code[LIST][f.next];
    return i && i.next === offset ? i[DOES].star : null;
  }
  // The function goes on somewhere else, and no jump took it there.
  #isCaught(f, offset) {
    return offset !== f.next && !f.last[DOES].moves && !this.#between(f, offset);
  }

  #put(f, name, node) {
    const held = f.regs.get(name);
    if (held) {
      held.node = node;
      held.epoch = this.#epoch;
    } else f.regs.set(name, { node, epoch: this.#epoch });
    this.#eyes.put?.(f, name, node);
  }
  #get(f, name) {
    const held = f.regs.get(name);
    // Only a call asks which function it is: a handler can be made anew each time, and be another one.
    if (name === '<closure>') return { ...constant(OTHER), itself: f.itself };
    if (!held) return constant(OTHER);
    if (this.#isOld(held) && !this.#keep?.keeps(held.node)) {
      const was = held.node;
      held.node = {
        op: 'reg',
        args: [],
        v: held.node.v,
        name,
        frame: f.id,
        code: f.code.number,
        serial: ++this.#serial,
        ...(held.node.itself && { itself: held.node.itself }),
        ...(isLookedUp(held.node) && { isLookedUp: true }),
      };
      held.epoch = this.#epoch;
      this.#eyes.aged?.(held.node, was);
    }
    return held.node;
  }
  // Reads a place. `v` is what V8 got there.
  #load(object, key, v) {
    if (key.op === 'const' && primitive(v) && (this.lists.has(object.v?.id) || this.#isOwn(object, key))) return constant(v); // prettier-ignore
    if (this.#firm.has(object.v?.id)) {
      if (primitive(v)) return constant(v);
      if (key.v === 'raw' && v instanceof Ref) this.#firm.add(v.id);
    }
    const variable = this.#aliases.get(object.v?.id)?.get(key.v);
    if (variable && isSame(this.heldAt(variable[0].v.id, variable[1].v)?.v, v)) {
      this.#eyes.onlyFor?.(key);
      return this.#load(...variable, v);
    }
    if (this.#paged.page && object.v?.id === this.#paged.page.v.id) this.#namesOfPage(key, v);
    this.#eyes.touch?.(object, key);
    if (key.v === 'buffer' && v instanceof Ref && object.v instanceof Ref) this.#eyes.bufferOf?.(object.v, v);
    const match = this.#matches.get(object.v?.id);
    const piece = match && !this.#isOld(match) && match.pieces.get(key.v);
    if (piece && isSame(piece.v, v)) {
      this.#eyes.onlyFor?.(key);
      return piece;
    }
    if (match && key.v === 'groups' && v instanceof Ref)
      this.#matches.set(v.id, { pieces: match.named, epoch: match.epoch });
    const cell = this.#place(object, key);
    if (this.#inner.size) this.#unpack(cell, v);
    const again = this.remembered?.get(cell, key, (node) => this.#again(node));
    if (again && isSame(again.v, v)) return again;
    const held = cell && this.#heldNow(object.v.id, key.v);
    let node = this.#eyes.isShared?.(object.v) ? undefined : held?.node;
    if (node?.low) node = this.#lengthOf(node);
    // How long a list is follows from what is put into it, and `arguments` has its length from the beginning.
    const isLength = key.v === 'length' && (object.v?.what === 'Array' || !node);
    if (cell && !isLength && !(node && isSame(node.v, v)))
      this.#eyes.surprise?.(object, key, v, !node && !held?.isOver);
    // Nobody wrote it, so what the browser says there is asked for again.
    if (node?.op === 'cell' && node.cell === cell && !node.from && primitive(v) && this.#eyes.isAsked?.(object.v))
      node = undefined;
    if (node && primitive(v) && !isSame(node.v, v) && this.unseen.size < MOST_CELLS) this.unseen.add(v);
    // An earlier read of the same place says how the address was found then. Two operands can name one place by chance.
    const isOther = () => this.precise && node.cell === cell && node.args[1] !== key && key.op !== 'const';
    if (!node || !isSame(node.v, v) || (this.#isOld(held) && !this.#keep?.keeps(node, cell)) || isOther()) {
      node = { op: 'cell', args: [object, key], v, cell, serial: ++this.#serial };
      if (cell) this.#cells.set(cell, { node, epoch: this.#written, at: this.steps });
    } else if (
      (typeof key.v === 'number' || typeof v === 'number' || (this.#eyes.everyRead && isLookedFor(object, key))) &&
      node.cell !== cell &&
      object.v.what !== 'scope'
    ) {
      // Known, because it was written in this stretch. That it was read all the same matters when a VM runs code it
      // just wrote, or keeps its position as `machine.at`.
      node = { op: 'cell', args: [object, key], v, cell, from: node, serial: ++this.#serial };
    } else if (this.#eyes.everyRead && node.op === 'cell' && node.cell === cell && isOtherWay(node.args, object, key)) {
      // The same place, but found in another way.
      node = { op: 'cell', args: [object, key], v, cell, from: node, serial: ++this.#serial };
    }
    this.#eyes.load?.(node, object, key);
    return isLength && this.#reached.has(object.v?.id) ? this.#longer(object, node) : node;
  }
  // The recording had entries for each pop() and behind each write. Another list can be shorter: pop() leaves an empty
  // one as it is, and a write behind the end makes it longer. The formula says both, also where it did not happen.
  // `low`: how many entries below its length at the beginning a list was at the least. A place with it is counted from
  // there, and src/decompile.js writes it as the pop() and push() that it was.
  #lengthOf(node) {
    const isMoved = node.op === '+' && node.args[1].op === 'const';
    const [base, more] = isMoved ? [node.args[0], node.args[1].v] : [{ ...node, low: 0 }, 0];
    const v = Math.max(base.v - node.low, 0);
    return (node.exact ??= Object.assign(plus(longest(plus(base, -node.low), constant(0), v), more + node.low), {
      of: node,
    }));
  }
  #longer({ v: { id } }, length) {
    const { keys, epoch } = this.#reached.get(id);
    this.#reached.delete(id);
    if (epoch !== this.#epoch) return length;
    const node = keys.reduce((most, key) => longest(most, plus(key, 1), length.v), length);
    this.#cells.set(`${id}.length`, { node, epoch: this.#written, at: this.steps });
    return node;
  }
  // The length that push() and pop() begin with, as it is kept.
  #lengthBefore(list, v) {
    const node = this.#load(list, LENGTH, v);
    if (!this.#isForCode) return node;
    return node.from?.of ?? (node.from?.op === '+' ? node.from : node);
  }
  // A node as if it was made now.
  #again(node) {
    const made = { ...node, serial: ++this.#serial };
    if (made.op === 'cell') this.#eyes.load?.(made, ...made.args);
    return made;
  }
  #isOwn({ v: object }, { v: key }) {
    if (!this.own || !(object instanceof Ref)) return false;
    if (object.what === 'scope') {
      const place = `${object.id}.${key}`;
      return this.own.places.has(place) && !this.results.has(place);
    }
    if (this.#worked.has(object.id)) return false;
    // Each script writes into the page by the names of its variables.
    if (object.id === this.#paged.page?.v.id) return false;
    // Only by name: a number that is known now can be the address of the next instruction.
    return typeof key === 'string' && this.own.objects.get(object.id) < this.steps;
  }
  // See unnamedPlace() for a key that is an object.
  #place(object, key) {
    const { v } = object;
    if (typeof v === 'string') return null;
    if (typeof key.v === 'symbol' || key.v instanceof Ref) return null;
    return v instanceof Ref ? `${v.id}.${key.v}` : null;
  }
  // What lay behind the end of a list that got shorter is gone, and must not come up again when it grows.
  #forgetBehind(id, length, was) {
    if (was - length < this.#cells.size) for (let n = length; n < was; n++) this.#cells.delete(`${id}.${n}`);
    else
      for (const cell of this.#cells.keys()) {
        const [holder, key] = cell.split('.');
        if (holder === String(id) && Number(key) >= length) this.#cells.delete(cell);
      }
  }
  // A variable of the page has two names, `answer` and `globalThis[name]`. From when the second one was used it is one
  // place, that of the object. Only for plain values: a list or an object is the same one by either name.
  #namesOfPage({ v: name }, v) {
    if (typeof name !== 'string' || !primitive(v) || this.#paged.names.has(name)) return;
    this.#paged.names.add(name);
    const cell = `${GLOBAL.v.id}.${name}`;
    const held = this.#cells.get(cell);
    if (held) this.#cells.set(`${this.#paged.page.v.id}.${name}`, held);
  }
  // The object in which a variable of the page is looked for. The outermost code of a script has only names for them.
  #ofPage({ v: name }, v) {
    if (name === 'globalThis' && v instanceof Ref) this.#paged.page ??= constant(v);
    return this.#frames.length > 1 && this.#paged.names.has(name) ? this.#paged.page : GLOBAL;
  }
  #store(object, key, node) {
    if (object.v === undefined || object.v === null) return; // It throws, and nothing is written
    const variable = this.#aliases.get(object.v?.id)?.get(key.v);
    if (variable) return this.#store(...variable, node);
    if (this.#paged.page && object.v?.id === this.#paged.page.v.id) this.#namesOfPage(key, node.v);
    this.#eyes.touch?.(object, key);
    if (object.name === 'fresh' && key.op === 'const' && this.#eyes.isInStep?.())
      (object.named ??= new Map()).set(key.v, this.#epoch);
    const { v: target } = object;
    this.#matches.get(target?.id)?.pieces.delete(key.v);
    if (key.v === 'lastIndex' && this.#patterns.has(target?.id)) this.#patterns.get(target.id).isLost = false;
    const kind = target instanceof Ref && target.what === 'typed' ? target.about : '';
    let kept = node;
    if (kind in CALC && primitive(node.v) && !/^(bigint|symbol)$/.test(typeof node.v)) {
      const v = CALC[kind](node.v);
      if (!Object.is(v, node.v) || !fits(node, kind)) kept = { op: kind, args: [node], v };
    }
    const cell = this.#place(object, key);
    let longer;
    let was; // How long a list was that gets shorter here
    if (key.v === 'length' && typeof node.v === 'number' && this.lengthOf(target) > node.v) {
      was = this.lengthOf(target);
      this.#forgetBehind(target.id, node.v, was);
    }
    if (cell) this.#cells.set(cell, { node: kept, epoch: this.#written, at: this.steps });
    this.remembered?.put(cell, object, key, kept);
    if (this.#keys.has(target?.id) && cell) this.#named(target.id, key.v);
    const entry = target instanceof Ref && this.#lengths.has(target.id) ? entryOf(key) : null;
    if (target instanceof Ref && this.#lengths.has(target.id)) {
      // A list that an instruction fills is as long as its input says, and no table of the code.
      if (entry && this.#eyes.isInStep?.()) this.#worked.add(target.id);
      if (entry?.v >= this.#lengths.get(target.id)) {
        // Who asks for the length behind that gets another one: `list[list.length] = 1; list[list.length] = 2;`
        longer = plus(entry, 1);
        // Another list can have ended behind this place already.
        const end = this.#cells.get(`${target.id}.length`)?.node;
        if (this.#isForCode && !key.low && !isFromEnd(key, target, end)) {
          const before = this.#lengths.get(target.id);
          const isKnown = this.#eyes.isOwnList?.(target);
          longer = longest(isKnown ? constant(before) : this.#load(object, LENGTH, before), longer, longer.v);
        }
        this.#lengths.set(target.id, entry.v + 1);
        this.#cells.set(`${target.id}.length`, { node: longer, epoch: this.#written, at: this.steps });
      }
      if (key.v === 'length' && typeof node.v === 'number') this.#lengths.set(target.id, node.v);
    }
    this.#eyes.write?.(cell, kept, object, key, was);
    if (key.v === 'length') this.#reached.delete(target?.id);
    else if (entry && !longer && !key.low && target.what === 'Array' && !isFromEnd(key, target))
      this.#reaches(target.id, entry);
    if (key.v === 'length') this.#sized.set(target?.id, this.#epoch);
    // An entry behind the end says itself that the list is longer, unless a length was written right before, as pop()
    // does: that one would be told as the last one.
    else if (longer && this.#sized.get(target.id) === this.#epoch) this.#store(object, LENGTH, longer);
  }

  // An entry that was there can lie behind the end of another list. Not one that is found from the end.
  #reaches(id, key) {
    if (!this.#lengths.has(id) || !this.#isForCode) return;
    if (this.#reached.get(id)?.epoch !== this.#epoch) this.#reached.set(id, { epoch: this.#epoch, keys: [] });
    this.#reached.get(id).keys.push(key);
  }
  #two(op, a, b) {
    if (!primitive(a.v) || !primitive(b.v)) {
      const v = /^==/.test(op) ? equal(a.v, b.v, op === '===') : OTHER;
      return { op, args: [a, b], v };
    }
    const v = calculate(op, a.v, b.v);
    if (a.op !== 'const' || b.op !== 'const' || v === OTHER) return { op, args: [a, b], v };
    const node = constant(v);
    this.#eyes.folded?.(node, a, b);
    return node;
  }
  // What `++` adds one to. What lies in memory can be a text the next time, which becomes a number first. A variable of
  // the interpreter that held a number counts something, unless this place is one of `texts`.
  #counted(node, f, i) {
    if (isNumeric(node) || typeof node.v === 'bigint') return node;
    if (typeof node.v !== 'number' || isInMemory(node) || this.texts.has(`${f.code.number}:${i.offset}`))
      return this.#one('number', node);
    this.#eyes.counts?.(node, f, i);
    return node;
  }
  #one(op, a) {
    return {
      op,
      args: [a],
      v: primitive(a.v) ? calculate(op, a.v) : op === '!' ? false : op === 'bool' ? true : OTHER,
    };
  }

  #execute(f, i, context) {
    const { name, operands: o, [DOES]: does } = i;
    const { acc } = f;
    if (does.star) {
      this.#put(f, does.star, acc);
      return;
    }
    if (does.two) {
      const [a, b] = does.smi ? [acc, constant(o[0])] : [this.#get(f, o[0]), acc];
      if (does.two !== '+' || !this.#joinsList(f, a, b)) f.acc = this.#two(does.two, a, b);
      return;
    }
    if (does.isJumpIf) {
      const asked = does.asks?.(acc);
      // `{} == null` has one answer, whatever the input is, and so has the way that super() goes.
      const isNew = this.#isForCode && acc.op === 'call' && acc.name === 'fresh' && acc.v instanceof Ref;
      const isKnown = isNew || (f.parents && name.startsWith('JumpIfTrue'));
      if (asked && !isKnown) this.#eyes.branch?.(asked, !falsy(asked.v), f, i);
      return;
    }
    if (does.loadsContext && context) {
      const [object, key] = [this.#scope(f, i, context), constant(does.isCurrent ? o[0] : o[1])];
      this.#catches(f, i, object, key);
      f.pending = (v) => {
        const late = this.#byName?.look(context, key.v, v);
        if (late) this.#store(object, key, late);
        return this.#load(object, key, v);
      };
      return;
    }
    if (does.storesContext && context) {
      this.#byName?.wrote(context, does.isCurrent ? o[0] : o[1], acc.v);
      const [object, key] = [this.#scope(f, i, context), constant(does.isCurrent ? o[0] : o[1])];
      if (key.v === CAUGHT) this.#caughtBy(f, i, true);
      if (this.#classes.has(acc.v?.id) || this.#privates.has(acc)) this.#apart(() => this.#store(object, key, acc));
      else this.#store(object, key, acc);
      if (does.isCurrent) f.stored = object; // Where a function keeps its variables, see #arguments()
      if (this.#privates.has(acc)) this.#privates.set(this.#place(object, key), this.#privates.get(acc));
      return;
    }
    const pool = (n) => constant(f.code.constants[o[n]]);
    // V8 tells what comes out; the node says how. A calculation that comes out differently here is not understood.
    const wait = (make) => {
      f.pending = make;
    };
    switch (name) {
      case 'Ldar':
        f.acc = this.#get(f, o[0]);
        return;
      case 'Star':
        this.#put(f, o[0], acc);
        return;
      case 'Mov':
        this.#put(f, o[1], o[0] === '<context>' ? constant(OTHER) : this.#get(f, o[0]));
        return;
      case 'LdaZero':
        f.acc = constant(0);
        return;
      case 'LdaSmi':
        f.acc = constant(o[0]);
        return;
      case 'LdaUndefined':
        f.acc = constant(undefined);
        return;
      case 'LdaNull':
        f.acc = constant(null);
        return;
      case 'LdaTrue':
        f.acc = constant(true);
        return;
      case 'LdaFalse':
        f.acc = constant(false);
        return;
      case 'LdaTheHole':
      case 'LdaTdzHole':
        f.acc = constant(OTHER);
        return;
      case 'LdaConstant':
        f.acc = pool(0);
        return;
      // A name of a property. It is made to a text again where it is used, which gives the same unless it is an object.
      case 'Inc':
        f.acc = this.#two('+', this.#counted(acc, f, i), oneFor(acc));
        return;
      case 'ForInStep':
        this.#put(f, o[0], this.#two('+', this.#get(f, o[0]), constant(1)));
        return;
      case 'Dec':
        f.acc = this.#two('-', acc, oneFor(acc));
        return;
      case 'Negate':
        f.acc = this.#one('neg', acc);
        return;
      case 'BitwiseNot':
        f.acc = this.#one('not', acc);
        return;
      case 'ToNumber':
        if (!isNumeric(acc)) f.acc = this.#one('number', acc);
        return;
      case 'ToNumeric':
        f.acc = this.#counted(acc, f, i);
        return;
      case 'ToBoolean':
        f.acc = this.#one('bool', acc);
        return;
      case 'ToName': // `{ [x]: 1 }`. A symbol is a name of its own
        if (typeof acc.v === 'symbol') return;
      // falls through
      case 'ToString': // `${x}`. What an object gives is only known behind it, and a function of the script can make it
        if (acc.op === 'const' && primitive(acc.v) && typeof acc.v !== 'symbol') f.acc = constant(CALC.text(acc.v));
        else if (isSurelyText(acc)) return;
        else if (acc.v instanceof Ref && !isText(acc.v)) wait((v) => this.#asText(f, acc, v ?? acc.v));
        else wait((v) => ({ op: 'text', args: [acc], v }));
        return;
      case 'ToBooleanLogicalNot':
      case 'LogicalNot':
        f.acc = this.#one('!', acc);
        return;
      case 'TestNull':
        f.acc = this.#two('===', acc, constant(null));
        return;
      case 'TestUndefined':
        f.acc = this.#two('===', acc, constant(undefined));
        return;
      case 'TestUndetectable': // `== null`, and V8 says it because of document.all
        wait((v) => ({ op: '==', args: [acc, constant(null)], v }));
        return;
      case 'TestTypeOf':
        f.acc = this.#two('===', this.#typeOf(acc), constant(TYPES[o[0]]));
        return;
      case 'TypeOf':
        f.acc = this.#typeOf(acc);
        return;
      case 'PushContext':
        f.regs.delete(o[0]); // It holds the scope from before now
        (f.scopes ??= new Map()).set(o[0], f.inner);
        f.own?.delete(f.inner);
        f.found?.delete(-f.inner - 1);
        f.catches?.delete(f.inner);
        if (f.thrown && f.inner >= 0) (f.catches ??= new Map()).set(f.inner, f.thrown);
        f.thrown = null;
        f.inner++;
        if (acc.within) (f.withs ??= new Map()).set(f.inner, acc.within);
        else f.withs?.delete(f.inner);
        return;
      case 'PopContext':
        f.inner = f.scopes?.get(o[0]) ?? (f.inner >= 0 ? 0 : NaN);
        return;
      case 'Return':
      case 'Jump':
      case 'JumpConstant':
      case 'ThrowReferenceErrorIfTdzHole':
        return;
      case 'JumpLoop':
        f.acc = constant(OTHER);
        return;
      case 'SwitchOnSmiNoFeedback':
        this.#eyes.pick?.(acc, f, i);
        return;
      case 'LdaLookupSlot':
      case 'LdaLookupSlotInsideTypeof':
      case 'LdaLookupContextSlot':
      case 'LdaLookupContextSlotInsideTypeof':
      case 'LdaLookupContextSlotNoCell':
      case 'LdaLookupContextSlotNoCellInsideTypeof': {
        const slot = name.startsWith('LdaLookupContext') ? o[1] : undefined;
        const { v: called } = pool(0);
        const [object, isLost] = this.#within(f, pool(0), i);
        if (object) {
          wait((v) => this.#load(object, pool(0), v));
          return;
        }
        wait((v) => {
          const place = isLost ? undefined : this.#placeByName(f, called, slot, v);
          return place ? this.#load(...this.#variable(place), v) : this.#given(v, name);
        });
        return;
      }
      case 'StaLookupSlot': {
        const [object, isLost] = this.#within(f, pool(0), i);
        if (object) {
          this.#store(object, pool(0), acc);
          return;
        }
        if (isLost) {
          this.#eyes.lost?.(pool(0).v, acc);
          return;
        }
        const place = this.#byName.write(pool(0).v, acc, this.position);
        if (place) this.#store(...this.#variable(place), acc);
        else this.#eyes.lost?.(pool(0).v);
        return;
      }
      case 'LdaLookupGlobalSlot':
      case 'LdaLookupGlobalSlotInsideTypeof':
      case 'LdaGlobal':
      case 'LdaGlobalInsideTypeof': {
        const key = pool(0);
        wait((v) => {
          const place = this.#byName?.readOfEval(key.v, v);
          return place ? this.#load(...this.#variable(place), v) : this.#load(this.#ofPage(key, v), key, v);
        });
        return;
      }
      // What a module exports is kept in its cells, for all functions in it. What it imports can change in between.
      case 'LdaModuleVariable': {
        const place = this.#variable({ context: `module ${f.code.script}`, slot: o[0] });
        wait((v) => this.#load(...place, v));
        return;
      }
      case 'StaModuleVariable':
        this.#store(...this.#variable({ context: `module ${f.code.script}`, slot: o[0] }), acc);
        return;
      case 'StaGlobal':
        this.#store(this.#ofPage(pool(0), acc.v), pool(0), acc);
        if (this.#frames.length === 1 && this.#paged.names.has(pool(0).v))
          this.#cells.delete(`${this.#paged.page.v.id}.${pool(0).v}`);
        f.acc = constant(OTHER);
        return;
      case 'GetNamedProperty': {
        const [object, key] = [this.#get(f, o[0]), pool(1)];
        this.#gets(f, object, key);
        return;
      }
      case 'GetKeyedProperty':
      case 'GetEnumeratedKeyedProperty': {
        const object = this.#get(f, o[0]);
        const key = this.#keyOf(acc);
        this.#gets(f, object, key);
        return;
      }
      case 'SetNamedProperty':
      case 'DefineNamedOwnProperty':
      case 'DefineNamedOwnPropertyInLiteral':
        if (pool(1).v === 'length') this.#deleted = this.steps;
        if (name === 'SetNamedProperty') this.#assign(f, this.#get(f, o[0]), pool(1), acc);
        else this.#defineOwn(this.#get(f, o[0]), pool(1), acc);
        if (name.endsWith('InLiteral')) this.#literals.get(this.#get(f, o[0]).v?.id)?.(pool(1).v);
        f.acc = constant(OTHER);
        return;
      // As if it were a method of the object: it changes it, and gives whether it could.
      case 'DeletePropertySloppy':
      case 'DeletePropertyStrict': {
        const args = [this.#get(f, o[0]), acc];
        const cell = this.#place(...args);
        wait((v) => {
          if (cell) this.#cells.delete(cell);
          this.#deleted = this.steps;
          this.#aliases.get(args[0].v?.id)?.delete(this.#keyOf(acc).v);
          this.#withoutAccessor(...args);
          return this.#accessed(f, DELETES, args, v);
        });
        return;
      }
      case 'SetKeyedProperty':
      case 'DefineKeyedOwnProperty':
      case 'StaInArrayLiteral': {
        const [object, key] = [this.#get(f, o[0]), this.#keyOf(this.#get(f, o[1]))];
        // Behind `...from` an entry of a list has no number of its own: it comes behind all that is there.
        const isBehind = name === 'StaInArrayLiteral' && key.op !== 'const' && key.v === this.lengthOf(object.v);
        if (key.v === 'length') this.#deleted = this.steps;
        if (isBehind && this.#isForCode) this.#push(object, [acc], key.v + 1);
        else if (name === 'SetKeyedProperty') this.#assign(f, object, key, acc);
        else this.#defineOwn(object, key, acc);
        f.acc = constant(OTHER);
        return;
      }
      case 'DefineKeyedOwnPropertyInLiteral':
        this.#store(this.#get(f, o[0]), this.#get(f, o[1]), acc);
        return;
      case 'CallProperty0':
      case 'CallProperty1':
      case 'CallProperty2':
        this.#callOf(f, o[0], this.#get(f, o[1]), (i[ROW] ??= o.slice(2, 2 + Number(name.at(-1)))));
        return;
      case 'CallUndefinedReceiver0':
      case 'CallUndefinedReceiver1':
      case 'CallUndefinedReceiver2':
        this.#callOf(f, o[0], constant(undefined), (i[ROW] ??= o.slice(1, 1 + Number(name.at(-1)))));
        return;
      case 'CallUndefinedReceiver':
        this.#callOf(f, o[0], constant(undefined), (i[ROW] ??= row(o[1], o[2])));
        return;
      case 'CallProperty':
      case 'CallAnyReceiver':
      case 'CallWithSpread': {
        const [self, ...rest] = (i[ROW] ??= row(o[1], o[2]));
        this.#callOf(f, o[0], self ? this.#get(f, self) : constant(undefined), rest, name === 'CallWithSpread');
        return;
      }
      case 'TestIn':
      case 'TestInstanceOf': {
        const args = [this.#get(f, o[0]), acc];
        const op = name === 'TestIn' ? 'in' : 'instanceof';
        wait((v) => this.#asked({ op, args, v, serial: ++this.#serial }));
        return;
      }
      default:
    }
    if (name === 'CallRuntime') this.#directEval(f, row(o[1], o[2]));
    const isClass =
      this.#isForCode &&
      name === 'CallRuntime' &&
      o[2] > 2 &&
      this.#getsParent(...row(o[1], 3).map((r) => this.#get(f, r)));
    // A walk that begins later has not seen them made, and what it gives has to be the same.
    if (name === 'CallRuntime' && (o[2] === 4 || o[2] === 5) && this.#isForCode)
      this.#getsAccessor(...row(o[1], o[2]).map((r) => this.#get(f, r)));
    if (name === 'GetNamedPropertyFromSuper' && this.#isForCode) {
      f.set = { by: i, object: this.#get(f, o[0]), args: [] };
      wait((v) => {
        if (isCode(v)) return constant(v); // A method: which one it is follows from the classes
        return f.returned && isSame(f.returned.v, v) ? f.returned : this.#given(v, name);
      });
      return;
    }
    if (name === 'Construct' || name === 'ConstructWithSpread') {
      const args = (i[ROW] ??= row(o[1], o[2])).map((r) => this.#get(f, r));
      this.#construct(f, this.#get(f, o[0]), args, name === 'ConstructWithSpread');
      return;
    }
    if (name === 'ConstructForwardAllArgs' && this.#isForCode) {
      const { list, at } = f.passed;
      const args = f.given.map((v, n) =>
        f.passed[n] && isSame(f.passed[n].v, v) ? f.passed[n] : this.#given(v, name),
      );
      this.#construct(f, this.#get(f, o[0]), list ? [...args.slice(1, at), list] : args.slice(1), !!list);
      return;
    }
    if (this.#isForCode && this.#goesOverNames(f, i, acc)) return;
    if (name === 'CreateRegExpLiteral' && this.#eyes.isProgram) {
      const pattern = patternOf(f.code.constants[o[0]], o[2]);
      wait((v) => {
        this.#learn(v, pattern);
        if (!this.#isForCode || !pattern) return this.#madeOf(v, name);
        const args = [constant(pattern.source), constant(pattern.flags)];
        return this.#made(f, { name: 'fresh', kind: 'regexp', args }, v);
      });
      return;
    }
    if (this.#isForCode && this.#spreads(f, i)) return;
    if (/^Create(Empty)?(Array|Object)Literal$/.test(name)) {
      const kind = name.includes('Array') ? 'array' : name === 'CreateEmptyObjectLiteral' ? 'object' : 'filled object';
      const { offset } = i;
      wait((v) => {
        const length = kind === 'array' ? this.#lengths.get(v?.id) : undefined;
        const own = name.includes('Empty') ? null : this.#literalsOf(f.code, offset, length);
        const node = this.#made(
          f,
          { name: 'fresh', kind: own && !length ? 'object' : kind, isLiteral: !!own, args: [] },
          v,
        );
        if (kind !== 'array' && v instanceof Ref) this.#named(v.id);
        if (name === 'CreateEmptyArrayLiteral' && (f.outside || !this.#eyes.isInStep?.())) this.#stacks.add(v?.id);
        const put = (after) => {
          this.isInLiteral = true;
          for (const [key, value, by] of own) {
            if (by !== after) continue;
            if (value instanceof Inner && this.#eyes.isInStep?.() && !f.outside) this.#fills(f, node, key, value);
            else if (value instanceof Inner) this.#keeps(v, key, value);
            else this.#store(node, constant(key), constant(value));
          }
          this.isInLiteral = false;
        };
        if (!own || !(v instanceof Ref)) return node;
        put(undefined);
        // The rest is there already as well, but the fields have the order in which they stand in the code.
        if (!length && own.some(([, , after]) => after !== undefined)) this.#literals.set(v.id, put);
        return node;
      });
      return;
    }
    if (name === 'CreateClosure' && this.#eyes.isNew) {
      wait((v) => {
        if (!(v instanceof Ref)) return constant(v);
        this.#eyes.makes?.(v, f);
        if (this.#eyes.isNew(v)) return this.#withScopes(f, this.#made(f, { name: 'fresh', kind: 'function', args: [] }, v)); // prettier-ignore
        return (
          this.#withVariables(f, v) ??
          (this.#eyes.isOneOfMany?.(v)
            ? this.#made(f, { name: 'fresh', kind: 'closure', args: [constant(v)] }, v)
            : constant(v))
        );
      });
      return;
    }
    if (name === 'Throw' || name === 'ReThrow') this.#thrown = { node: acc, step: this.steps, outside: f.outside };
    if (name === 'CreateCatchContext') f.thrown = { node: this.#get(f, o[0]), epoch: this.#epoch };
    if (name === 'CreateWithContext') {
      const within = this.#get(f, o[0]);
      wait((v) => ({ ...this.#given(v, name), within }));
      return;
    }
    const rule = ruleOf(name);
    if (!rule) this.unhandled.set(name, (this.unhandled.get(name) ?? 0) + 1);
    for (const register of outputsOf(i))
      this.#put(f, register, name === 'ToObject' && acc.v instanceof Ref ? acc : this.#given(OTHER, name));
    if (name === 'FindNonDefaultConstructorOrConstruct') this.#findsParents(f, o[0], outputsOf(i)[1]);
    if (name === 'SuspendGenerator') this.#suspend(f, o[0]);
    if (name === 'ResumeGenerator' && !this.#resume(f, o[0])) {
      // Which run of the function this is can be known by the value that it goes on with.
      wait((v) => {
        const all = this.#suspended.get(f.code.number);
        const those = this.#eyes.runsWith?.(this.#withArguments(f, all), v) ?? [];
        if (those.length > 1) this.#mix(all, those, o[0]);
        this.#resume(f, o[0], those[0]);
        return v === undefined || v instanceof Ref ? constant(v) : this.#given(v, name);
      });
      return;
    }
    if (rule === 'nothing') return;
    const isPrivate = name === 'CallRuntime' && o[2] === 1 && /^#/.test(String(this.#get(f, o[1]).v));
    const field = isPrivate && this.#fieldAt(this.#get(f, o[1]).v, `${f.code.number}:${i.offset}`);
    wait((v) => {
      // `[...x]` and `(...x) => x`
      if (!this.#isForCode && /^Create(ArrayFromIterable|RestParameter)$/.test(name)) this.#worked.add(v?.id);
      // Which function that is follows from the code. Any other object is a new one each time, made of who knows what.
      if (v === undefined || (v instanceof Ref && (!this.#isForCode || name === 'CreateClosure'))) return constant(v);
      if (name === 'GetTemplateObject' && v instanceof Ref) this.#firm.add(v.id);
      // Its prototype. Only `super` asks for that one, and what is found there follows from the classes.
      if (isClass && v instanceof Ref && this.#eyes.isNew?.(v)) {
        this.#classes.add(v.id);
        return this.#made(f, { name: 'fresh', kind: 'object', args: [] }, v);
      }
      if (name === 'CreateRestParameter' && v instanceof Ref) return this.#rest(f, v) ?? this.#madeOf(v, name);
      if (/^Create(Unm|M)appedArguments$/.test(name) && v instanceof Ref) return this.#arguments(f, i, v);
      const node = this.#madeOf(v, name);
      if (field && v === OTHER) this.#privates.set(node, constant(field));
      return node;
    });
  }
  // V8 finds a private field, `this.#at`, by a symbol that a variable of the class holds. The trace writes no symbols
  // down, so the field gets a name here: that of the class, and a number if several classes have one of that name.
  #fieldAt(name, site) {
    if (!this.#fields.has(name)) this.#fields.set(name, []);
    const sites = this.#fields.get(name);
    if (!sites.includes(site)) sites.push(site);
    const n = sites.indexOf(site) + 1;
    return `private ${name}${n > 1 ? ` ${n}` : ''}`;
  }
  #keyOf(node) {
    if (node.v !== OTHER) return node;
    return this.#privates.get(node) ?? this.#privates.get(node.cell) ?? node;
  }
  // A generator or an async function stops, and later goes on in a new frame with the registers it had.
  #suspend(f, register) {
    const { number: code } = f.code;
    if (!this.#suspended.has(code)) this.#suspended.set(code, new Map());
    const { v } = this.#get(f, register);
    this.#suspended
      .get(code)
      .set(v instanceof Ref ? v.id : f.id, new Map([...f.regs].map(([name, held]) => [name, { ...held }])));
  }
  // The runs that stopped with the arguments that this one goes on with.
  #withArguments(f, all) {
    const known = [...f.regs].filter(([name, { node }]) => /^a\d/.test(name) && node.v !== OTHER);
    const isLike = (held) =>
      known.every(([name, { node }]) => {
        const old = held.get(name)?.node;
        return !old || old.v === OTHER || isSame(old.v, node.v);
      });
    return [...all].filter(([, held]) => isLike(held)).map(([id]) => id);
  }
  // Nothing tells these runs apart, so a variable of each can be that of any. Only its generator stays its own.
  #mix(all, those, generator) {
    const names = new Set(those.flatMap((id) => [...all.get(id).keys()]));
    names.delete(generator);
    for (const name of names) {
      const held = those.map((id) => all.get(id).get(name)).filter(Boolean);
      const node = this.#eyes.oneOf(held.map((h) => h.node));
      for (const id of those) all.get(id).set(name, { ...held[0], node });
    }
  }
  // False when several runs of it wait and `known` does not say which one this is.
  #resume(f, register, known) {
    const all = this.#suspended.get(f.code.number);
    if (!all) return true;
    const asked = this.#frames.at(-2)?.call?.receiver?.v?.id;
    // Without a call to next() it is only certain when no other one waits.
    const id = all.has(asked) ? asked : all.size === 1 ? [...all.keys()][0] : known;
    if (id === undefined) return false;
    for (const [name, { node }] of all.get(id)) {
      const now = f.regs.get(name)?.node;
      if (!/^a\d|^</.test(name) || (now && Object.is(now.v, node.v))) this.#put(f, name, node);
    }
    all.delete(id);
    if (!f.regs.has(register)) this.#put(f, register, this.#given(OTHER, 'ResumeGenerator'));
    return true;
  }
  #asked(node) {
    const [key, object] = node.args;
    if (node.op !== 'in') return node;
    const answer = key.op === 'const' ? this.answers.get(`${object.v?.id} ${key.v}`) : undefined;
    if (answer !== undefined && answer === node.v) return constant(answer);
    if (node.v === true && this.#wasNamed(object, key)) return constant(true);
    this.#eyes.asked?.(node);
    return node;
  }
  // `const o = {}; o.m = x; 'm' in o`: an object that the instruction made has what it was given by name, whatever the
  // input is. As a question it would be asked before the object is filled. What hung on a condition is only certain in
  // the same instruction, which has that condition.
  #wasNamed(object, key) {
    const isHere = key.op === 'const' && object.named?.get(key.v) === this.#epoch;
    const held = isHere && this.#heldNow(object.v.id, key.v);
    return !!held && !held.isOver;
  }
  // `class A extends B`: V8 hands a description, the constructor and B to its runtime. A parent that the program picks
  // is another one the next time.
  #getsParent({ v: about }, { v: constructor }, parent) {
    if (about !== OTHER || constructor?.what !== 'function') return false;
    const [holder, key] = parent.op === 'cell' ? parent.args : [];
    if (this.#eyes.isInStep?.()) this.#classes.add(constructor.id);
    const isFixed = key ? key.op === 'const' : /^(const|global|reg)$/.test(parent.op) || parent.name === 'fresh';
    if (isCode(parent.v) && (isFixed || !this.#eyes.isInStep?.()))
      this.#parents.set(constructor.id, holder?.v.about === 'global' ? parent : constant(parent.v));
    return true;
  }
  // `super()`: V8 looks for the next constructor above that somebody wrote. If there is none it makes the object at
  // once and leaves the call out. Which of them it was shows only behind that.
  #findsParents(f, from, register) {
    const { v, itself = v } = this.#get(f, from);
    const parents = [];
    for (let up = this.#parents.get(itself?.id); up; up = this.#parents.get(up.v.id)) parents.push(up);
    if (!parents.length) return;
    f.parents = { ...this.#given(OTHER, 'a constructor'), parents };
    this.#put(f, register, f.parents);
  }
  #builds(f) {
    const v = Object.assign(new Ref(BOXES + ++this.#serial, 'object', ''), { isUnseen: true });
    if (!this.#eyes.isNew?.(v)) return;
    const node = this.#made(f, { name: 'fresh', kind: 'instance', args: [] }, v);
    this.#named(v.id);
    for (const [name, held] of f.regs) if (held.node === f.parents) this.#put(f, name, node);
  }
  // An object of #builds() gets its number.
  #isSeen(node, v) {
    if (node?.v?.isUnseen && v instanceof Ref && !v.isUnseen) this.#isRead(node, v);
  }
  #ranUnseen(f, v) {
    if (f.entered || !(v instanceof Ref) || v.what !== 'function') return;
    this.unwatched.set(v.about, (this.unwatched.get(v.about) ?? 0) + 1);
  }
  #construct(f, called, args, isSpread) {
    const { parents } = called;
    const callee = parents?.at(-1).v.what === 'native' ? parents.at(-1) : called;
    const made = { callee, receiver: undefined, args, name: 'new', isSpread, parents };
    f.call = made;
    const newest = this.#newest;
    const native = (!isSpread || this.#isForCode) && callee.v instanceof Ref && callee.v.what === 'native';
    if (makesCode(callee.v)) this.#eyes.makesCode?.(args);
    f.pending = (v) => {
      if (made.built && isSame(made.built.v, v)) return made.built;
      if (!native) this.#isSeen(f.returned, v);
      // From the constructor of a class above
      if (this.#isForCode && !native && f.returned && isSame(f.returned.v, v)) return f.returned;
      this.#ranUnseen(f, callee.v);
      if (!native) return this.#madeOf(v, `new ${callee.v instanceof Ref ? callee.v.about : ''}`);
      if (v instanceof Ref && COLLECTIONS.has(callee.v.about)) v.collection = callee.v.about;
      if (callee.v.about === 'Map' && !args.length && v instanceof Ref) this.#maps.add(v.id);
      if (args[0]?.v instanceof Ref && !isSpread) this.#eyes.view?.(v, args[0].v, args[1]?.v, callee.v.about);
      if (callee.v.about === 'RegExp' && !isSpread) this.#learn(v, patternOf(args[0]?.v, args[1]?.v));
      this.#workedOut(v, args, newest);
      return this.#made(f, { name: 'new', callee, args: isSpread ? spreadLast(args) : args }, v);
    };
  }
  // `f(...a, b)` and `new F(...a, b)`: V8 puts everything into a list and hands that to its own Reflect.apply() or
  // Reflect.construct(). Only the first gets a list as its third argument.
  #reflect(f, [callee, ...given]) {
    if (given.length === 2 && given[1].v?.what === 'Array') this.#call(f, callee, given[0], [given[1]], true);
    else this.#construct(f, callee, given.slice(0, 1), true);
    return true;
  }
  // What the language has a sign for and no function: `[...from]`, `{ ...from }`, `{ a: 1, ...from }`,
  // `const { a, ...rest } = from`, calls with `...from` in front of other arguments, and the iterator of `from`. Gives
  // whether it was one of these.
  #spreads(f, { name, operands: o }) {
    const given = () => row(o[1], o[2]).map((r) => this.#get(f, r));
    if (name === 'CallJSRuntime') return this.#reflect(f, given());
    if (name === 'CloneObject') return this.#makes(f, 'copy', [this.#get(f, o[0])]);
    if (name === 'GetIterator') return this.#iterates(f, this.#get(f, o[0]));
    if (name === 'InvokeIntrinsic') return this.#copies(f, INTRINSICS[o[0]], given());
    if (name !== 'CreateArrayFromIterable') return false;
    const from = f.acc;
    f.pending = (v) => {
      this.#eyes.takes?.([from]);
      return this.#listOf(f, v, [spread(from)], this.entriesOf(from));
    };
    return true;
  }
  // `for (const one of from)`, `const [a, b] = from` and `f(a, ...from, b)` ask for the iterator and then call its
  // next() like any other code. A function of the script that makes it was followed itself.
  #iterates(f, from) {
    f.pending = (v) => {
      if (f.returned && isSame(f.returned.v, v)) return f.returned;
      this.#eyes.takes?.([from]);
      return this.#made(f, { name: 'fresh', kind: 'iterator', args: [from] }, v);
    };
    return true;
  }
  // A new list `[...args]`. What lies in it is known as a value: whoever reads it, or is called with it, takes it out
  // of the new list.
  // `isPassed`: it holds what the caller gave.
  #listOf(f, v, args, entries, isPassed = false) {
    const node = this.#made(f, { name: 'fresh', kind: args.length ? 'list' : 'array', args, isPassed }, v);
    if (args.some((one) => one.op === 'spread' && !isFirm(one))) this.#worked.add(v.id);
    this.#holds(v, entries);
    return node;
  }
  #holds({ id }, entries) {
    entries.forEach((held, n) => held && this.#cells.set(`${id}.${n}`, { v: held.v, epoch: -1, at: this.steps }));
  }
  // `(a, ...rest) => rest` is a list of what the caller passed. Null if nobody saw all of that.
  #rest(f, v) {
    const { formals, passed } = f;
    if (!formals) return null;
    const { list, at } = passed;
    const nodes = passed.slice(formals);
    if (list && at < formals) {
      // The parameters took the first ones of the list.
      if (list.v?.what !== 'Array' || nodes.length !== this.lengthOf(v)) return null;
      this.#eyes.takes?.([list]);
      const args = [list, constant(formals - at)];
      const node = this.#made(f, { name: 'slice', callee: SLICE, args }, v);
      this.#worked.add(v.id);
      this.#holds(v, nodes);
      return node;
    }
    // What another instruction bound to the function is not known here.
    const args = Array.from(list ? passed.slice(formals, at) : nodes);
    if (args.includes(undefined) || nodes.length !== this.lengthOf(v)) return null;
    return this.#listOf(f, v, list ? [...args, spread(list)] : args, nodes, true);
  }
  // The object itself has no name in the code. What it holds is what the caller passed.
  #arguments(f, { name, offset }, v) {
    const { given, formals, passed } = f;
    const pieces = new Map();
    for (let n = 1; n < given.length; n++) {
      const node = n < formals ? this.#get(f, `a${n - 1}`) : passed[n];
      if (node && isSame(node.v, given[n])) pieces.set(n - 1, node);
    }
    const isAlias = name === 'CreateMappedArguments' && f.stored;
    if (this.#isForCode && !isAlias && !passed.list && pieces.size === given.length - 1 && this.#eyes.isNew(v)) {
      const entries = [...pieces.values()];
      return this.#listOf(f, v, entries, entries, true);
    }
    if (passed.list) {
      this.#worked.add(v.id);
      const length = this.#load(passed.list, LENGTH, this.lengthOf(passed.list.v));
      pieces.set('length', plus(length, passed.at - 1));
    }
    this.#matches.set(v.id, { pieces, named: new Map(), epoch: this.#epoch });
    if (isAlias) {
      const slots = slotsOf(f.code[LIST], offset).filter(([n]) => n + 1 < given.length);
      this.#aliases.set(v.id, new Map(slots.map(([n, slot]) => [n, [f.stored, constant(slot)]])));
    }
    return this.#madeOf(v, name);
  }
  #makes(f, kind, args) {
    f.pending = (v) => {
      this.#eyes.takes?.(args.slice(0, 1));
      if (v instanceof Ref && !args.every(isFirm)) this.#worked.add(v.id);
      return this.#made(f, { name: 'fresh', kind, args }, v);
    };
    return true;
  }
  // `for (const k in x)`. V8 keeps the names in registers of its own, and the trace has them one by one. Here they are
  // a list that is made at the beginning, and the loop goes on until an entry of it is undefined.
  #goesOverNames(f, i, acc) {
    const { name, operands: o } = i;
    const after = f.code[LIST][i.next];
    // A text has names as well, the numbers of its characters.
    if (name === 'ToObject' && after?.name === 'ForInEnumerate') this.#put(f, o[0], acc);
    else if (name === 'ForInEnumerate') {
      const of = this.#get(f, o[0]);
      f.names = this.#made(
        f,
        { name: 'fresh', kind: 'names', args: [of] },
        new Ref(BOXES + ++this.#serial, 'Array', ''),
      );
      f.names.v.since = this.steps;
    } else if (name === 'ForInPrepare') for (const register of outputsOf(i)) this.#put(f, register, f.names);
    else if (/^JumpIfForInDone/.test(name)) f.over = { at: this.#get(f, o[1]), names: this.#get(f, o[2]), i };
    else if (name === 'ForInNext') {
      const [names, at] = [this.#get(f, o[2]), this.#get(f, o[1])];
      const { since } = names.v ?? {}; // Unknown if this walk began inside of the loop
      f.pending = (v) => {
        // V8 leaves out what is gone by now, and which name that was is not in the trace.
        if (!isText(v) || since === undefined || this.#deleted > since) return this.#given(v, name);
        return this.#load(names, at, v);
      };
    } else return false;
    return true;
  }
  // Behind the last name. In the other rounds `if (k === undefined)` asks the same: V8 has it behind each ForInNext.
  #namesAreOver(f, offset) {
    const { at, names, i } = f.over;
    f.over = null;
    if (offset === i.next) return;
    const next = f.code[LIST][i.next];
    this.#eyes.branch?.(is('===', this.#load(names, at, undefined), undefined), true, f, f.code[LIST][next.next]);
  }
  // `{ a: 1, ...from }`, and `const { a, ...rest } = from`.
  #copies(f, name, args) {
    if (name === 'CopyDataPropertiesWithExcludedPropertiesOnStack') return this.#makes(f, 'rest', args);
    if (name !== 'CopyDataProperties') return false;
    f.pending = (v) => {
      this.#spoiled.set(args[0].v?.id, this.steps);
      this.#made(f, { name: 'assign', callee: ASSIGN, args: [constant(undefined), ...args] }, args[0].v);
      return constant(v);
    };
    return true;
  }
  // For a direct eval of a text V8 first asks its runtime for the function that the text becomes, with eval itself and
  // the text.
  #directEval(f, registers) {
    if (registers.length < 2) return;
    const [callee, text] = registers.slice(0, 2).map((r) => this.#get(f, r));
    if (makesCode(callee.v)) this.#eyes.makesCode?.([text]);
  }
  // A call of eval or of the constructor of functions, also through apply(), call() or Reflect.
  #makesCode({ v: callee }, receiver, args) {
    const [first, second, third] = args;
    const entries = (list) =>
      [...Array(this.#lengths.get(list?.v?.id) ?? 0).keys()].map((n) => this.peek(list.v.id, n)).filter(Boolean);
    if (makesCode(callee)) this.#eyes.makesCode?.(args);
    else if (makesCode(receiver?.v) && callee?.about === 'call') this.#eyes.makesCode?.(args.slice(1));
    else if (makesCode(receiver?.v) && callee?.about === 'apply') this.#eyes.makesCode?.(entries(second));
    else if (makesCode(first?.v)) this.#eyes.makesCode?.(entries(callee?.about === 'construct' ? second : third));
  }
  // What such an object holds is no constant, although the script never wrote it. Of an object that it was made of only
  // the number is known here, and not whether another one can be there the next time.
  isWorkedOut(v) {
    return this.#worked.has(v?.id);
  }
  #workedOut(v, from, newest) {
    if (v instanceof Ref && v.id > newest && !from.every(isFirm)) this.#worked.add(v.id);
  }
  // A new object. Like a call, it stays where it is: made twice, it is two objects.
  #made(f, about, v) {
    const length = about.kind === 'array' ? (this.#lengths.get(v?.id) ?? 0) : 0;
    const node = { op: 'call', receiver: undefined, pure: false, v, length, serial: ++this.#serial, ...about };
    if (about.name === 'new') this.#eyes.takes?.(about.args);
    this.#eyes.call?.(node, f);
    return node;
  }
  #typeOf(node) {
    return { op: 'typeof', args: [node], v: typeOf(node.v) };
  }
  #variable({ context, slot }) {
    return [constant(this.#context(context)), constant(slot)];
  }
  // The constructors of the classes that an instruction made, and their prototypes, by number. A variable of V8's own
  // that holds one says nothing about the program: what is found with it is known here.
  #classes = new Set();
  #parents = new Map(); // Constructor of a class -> what its class extends
  #firm = new Set(); // Numbers of the lists that a tag of a template gets: one for each place in the code, and frozen
  #aliases = new Map(); // `arguments` of a sloppy function -> { its key -> the variable of that parameter }
  #matches = new Map(); // List that exec() gave -> { pieces, epoch }: the letters of the text that lie in it
  #patterns = new Map(); // Regular expression that goes on at its lastIndex -> { source, flags }
  #contexts = new Map();
  #literalsOf;
  #thrown = null; // By the last `throw`: { node, step, outside }
  #bound = new Map(); // Number of a function that bind() gave -> { args: `this` and what was bound, epoch }
  #inner = new Map(); // Place in a literal -> what lies in the list there, until its number is known
  #filled = new Map(); // The same place -> the list that the program makes for it, see #fills()
  #unseen = 0; // How many lists have a number that is not in the trace
  #keys = new Map(); // Number of an object -> the names in it that are known
  // `[[1, 2], x]`: the inner list has a number only when somebody reads it.
  #keeps({ id }, key, inner) {
    this.#inner.set(`${id}.${key}`, inner);
    this.#named(id, key);
  }
  // In a literal of a handler the program makes such a list by itself. Its number shows when it is read, if ever.
  #fills(f, holder, key, inner) {
    const { isList, entries } = inner;
    const v = new Ref(BOXES + ++this.#serial, isList ? 'Array' : 'object', isList ? '0' : '');
    if (isList) this.#lengths.set(v.id, 0);
    const node = this.#made(f, { name: 'fresh', kind: isList ? 'array' : 'object', args: [] }, v);
    this.#named(v.id);
    for (const [name, value] of entries)
      if (value instanceof Inner) this.#fills(f, node, name, value);
      else this.#store(node, constant(name), constant(value));
    this.#store(holder, constant(key), node);
    this.#keeps(holder.v, key, inner);
    this.#filled.set(`${holder.v.id}.${key}`, node);
  }
  #named(id, ...names) {
    const keys = this.#keys.get(id);
    if (keys) for (const key of names) keys.add(key);
    else if (this.#keys.size < MOST_KEYED) this.#keys.set(id, new Set(names));
  }
  // Nobody wrote it: it was there when the literal was made.
  #unpack(cell, v) {
    const inner = this.#inner.get(cell);
    if (!inner || !(v instanceof Ref)) return;
    this.#inner.delete(cell);
    this.#named(v.id);
    const [from, held] = [this.#filled.get(cell), this.#cells.get(cell)];
    this.#filled.delete(cell);
    if (from && held?.node === from) return this.#isRead(from, v);
    for (const [key, value] of inner.entries) {
      if (value instanceof Inner) this.#keeps(v, key, value);
      else {
        this.#cells.set(`${v.id}.${key}`, { v: value, epoch: -1, at: this.steps });
        this.#named(v.id, key);
      }
    }
  }
  // One of #fills() is read, which tells its number.
  #isRead(node, v) {
    const { v: was } = node;
    node.v = v;
    if (this.#lengths.has(was.id)) this.#lengths.set(v.id, this.#lengths.get(was.id));
    for (const key of [...this.#keys.get(was.id), ...Array(this.#lengths.get(was.id) ?? 0).keys(), 'length']) {
      for (const map of [this.#cells, this.#inner, this.#filled])
        if (map.has(`${was.id}.${key}`)) map.set(`${v.id}.${key}`, map.get(`${was.id}.${key}`));
      if (this.#cells.has(`${v.id}.${key}`)) this.#named(v.id, key);
    }
    this.#eyes.numbered?.(was, v);
  }
  // One that only a built-in function looks into never gets a number in the trace, so it gets one here.
  #unnumbered(cell) {
    const { isList, entries } = this.#inner.get(cell);
    const v = new Ref(UNNUMBERED + ++this.#unseen, isList ? 'Array' : 'object', isList ? `${entries.length}` : '');
    if (isList) this.#lengths.set(v.id, entries.length);
    this.#cells.set(cell, { v, epoch: -1, at: this.steps });
    this.#unpack(cell, v);
  }
  /**
   * What lies in a list or an object now, and in those that lie in it unless it `isFlat`: [[place, value] …], as far as
   * it is known.
   */
  contentsOf(whole, isFlat = false) {
    const found = [];
    const [left, seen] = [[whole], new Set()];
    while (left.length && found.length < MOST_WHOLE) {
      const v = left.pop();
      if (!(v instanceof Ref) || !/^(Array|object|typed)$/.test(v.what) || seen.has(v.id)) continue;
      seen.add(v.id);
      const length = Math.min(this.#lengths.get(v.id) ?? 0, MOST_WHOLE);
      for (const key of new Set([...Array(length).keys(), ...(this.#keys.get(v.id) ?? [])])) {
        const cell = `${v.id}.${key}`;
        if (this.#inner.has(cell) && !this.#filled.has(cell)) this.#unnumbered(cell);
        const held = this.#heldNow(v.id, key);
        if (!held || held.at < this.#rewritten.get(v.id)) continue; // Something else can lie there by now
        const value = held.node ? held.node.v : held.v;
        found.push([cell, value]);
        if (!isFlat) left.push(value);
      }
    }
    return found;
  }
  #suspended = new Map(); // Code -> generator -> its registers
  #context(id) {
    if (!this.#contexts.has(id)) {
      const isCopy = this.#eyes.isCopy?.(`c${id}`);
      this.#contexts.set(id, isCopy ? copyOf(id) : new Ref(`c${id}`, 'scope', ''));
    }
    return this.#contexts.get(id);
  }
  // `catch (e)`: the scope begins with what was caught in it, which no bytecode writes there.
  #catches(f, i, object, key) {
    const { node, epoch } = this.#caughtBy(f, i) ?? {};
    if (node && key.v === CAUGHT && epoch === this.#epoch && !this.#cells.has(this.#place(object, key)))
      this.#store(object, key, node);
  }
  // What `catch` caught in the scope that a bytecode uses. With `isOver` it gets another value.
  #caughtBy(f, { operands: o, [DOES]: does }, isOver) {
    if (!f.catches?.size) return undefined;
    const isCurrent = does.isCurrent || o[0] === '<context>';
    const at = (isCurrent ? f.inner : (f.scopes?.get(o[0]) ?? NaN)) - (does.isCurrent ? 0 : o[2]) - 1;
    const caught = f.catches.get(at);
    if (isOver) f.catches.delete(at);
    return caught;
  }
  #placeByName(f, name, slot, v) {
    const place = this.#byName?.read(name, slot, v);
    if (place || !this.#byName) return place;
    if (slot !== undefined) return this.#byName.readUnseen(name, slot, v);
    return f.withs?.size ? this.#byName.readInWith(name, v) : undefined;
  }
  // Inside of `with (object) { k = 1; }` V8 asks the objects from the inside out which of them has `k`, and so does the
  // program. [the one that has it], [] if none has, or [null, true] if nobody knows that.
  #within(f, key, i) {
    for (let level = f.inner; level > 0; level--) {
      const object = f.withs?.get(level);
      if (!object) continue;
      const has = this.#hasName(object, key.v);
      if (has === undefined) return [null, true];
      // An object that the instruction made has the same names for every input.
      const asked = { op: 'in', args: [key, object], v: has, serial: ++this.#serial };
      if (object.name !== 'fresh') this.#eyes.branch?.(asked, has, f, i);
      if (has) return [object];
    }
    return [];
  }
  // Whether an object has a property, or undefined if the recording does not say so.
  #hasName({ v, name, args }, key) {
    if (!(v instanceof Ref) || v.what !== 'object') return undefined; // A list keeps some names to itself, see unscopables
    const held = this.heldAt(v.id, key);
    if (held && !held.isOver) return true;
    const isAllKnown = name === 'fresh' && !args.length && !this.#spoiled.has(v.id);
    return isAllKnown && !(key in Object.prototype) ? false : undefined;
  }
  // The scope that a bytecode names. One that there are copies of is found through the function that runs, see
  // src/scope-copies.js, as long as nobody forgot how that one was found.
  #scope(f, { operands: o, [DOES]: does }, id) {
    const scope = this.#context(id);
    if (this.#eyes.findsScope) {
      const open = does.isCurrent || o[0] === '<context>' ? f.inner : (f.scopes?.get(o[0]) ?? NaN);
      this.#eyes.findsScope(f, (does.isCurrent ? 0 : o[2]) - open, id);
    }
    if (!(this.#eyes.usesScope || scope.what === COPY)) return constant(scope);
    // Counted from the scope that is the current one, or from one that PushContext put into a register.
    const isCurrent = does.isCurrent || o[0] === '<context>';
    const level = (does.isCurrent ? 0 : o[2]) - (isCurrent ? f.inner : (f.scopes?.get(o[0]) ?? NaN));
    if (level < 0 && scope.what === COPY) return this.#ownScope(f, -level - 1, scope);
    if (!(level >= 0) || !f.from || f.foundAt !== this.#epoch) {
      this.#eyes.usesOwnScope?.(f, level, scope);
      return constant(scope);
    }
    this.#eyes.usesScope?.(f, level, scope);
    if (scope.what !== COPY) return constant(scope);
    const [key, { id: holder }] = [scopeKey(level), f.from.v];
    f.levels ??= new Map();
    if (!f.levels.has(level))
      f.levels.set(level, {
        op: 'cell',
        args: [f.from, constant(key)],
        v: scope,
        cell: `${holder}.${key}`,
        serial: ++this.#serial,
      });
    return f.levels.get(level);
  }
  // One that the function which runs has made itself, `at` scopes inside of the one it was made in. It is a new object,
  // which the trace has a number for once something is written into it.
  #ownScope(f, at, scope) {
    if (!this.#eyes.isNew?.(scope)) return constant(scope);
    const own = this.#ownAt(f, at);
    if (own.node && own.node.v !== scope) return constant(scope);
    if (!own.node) {
      own.node = this.#made(f, { name: 'fresh', kind: 'object', args: [] }, scope);
      for (const [closure, level] of own.closures) this.#store(closure, constant(scopeKey(level)), own.node);
    }
    return own.node;
  }
  #ownAt(f, at) {
    f.own ??= new Map();
    if (!f.own.has(at)) f.own.set(at, { node: null, closures: [] });
    return f.own.get(at);
  }
  // A new function takes the scopes with it that it was made in.
  #withScopes(f, closure) {
    for (let level = 0; level < f.inner; level++) {
      const own = this.#ownAt(f, f.inner - 1 - level);
      if (own.node) this.#store(closure, constant(scopeKey(level)), own.node);
      else own.closures.push([closure, level]);
    }
    for (const [level, node] of f.levels ?? []) this.#store(closure, constant(scopeKey(level + f.inner)), node);
    return closure;
  }
  // `${x}` in a text: the same as String(x), but for a symbol, where it throws.
  #asText(f, acc, v) {
    const about = { op: 'call', name: 'String', args: [constant(undefined), acc], callee: constant(OTHER) };
    const node = { ...about, v, pure: !(acc.v instanceof Ref), serial: ++this.#serial };
    if (!node.pure) this.#eyes.takes?.([acc]);
    this.#eyes.call?.(node, f);
    return node;
  }
  // `text + list` makes a text of the list without a call. What that is shows in the text that comes out. Gives whether
  // it is one.
  #joinsList(f, a, b) {
    const [isFirst, isSecond] = [a, b].map(({ v }) => v instanceof Ref && v.what === 'Array');
    const other = isFirst ? b : a;
    if (isFirst === isSecond || !primitive(other.v) || typeof other.v === 'symbol') return false;
    f.pending = (v) => {
      const [whole, beside] = [String(v), String(other.v)];
      if (typeof v !== 'string' || !(isFirst ? whole.endsWith(beside) : whole.startsWith(beside)))
        return { op: '+', args: [a, b], v };
      const own = isFirst ? whole.slice(0, whole.length - beside.length) : whole.slice(beside.length);
      const text = this.#asText(f, isFirst ? a : b, own);
      return this.#two('+', ...(isFirst ? [text, b] : [a, text]));
    };
    return true;
  }
  // What lies in a place of memory: { v }, or undefined. Of an old value only that is kept.
  #heldAt(object, key) {
    const held = this.#cells.get(this.#place(object, key));
    return held && { v: held.node ? held.node.v : held.v };
  }
  // A new function with the values of the variables that it uses from outside, see src/made-functions.js, or null.
  #withVariables(f, v, isLate = false) {
    const takes = this.#eyes.takesOf?.(v);
    if (!takes) return null;
    const places = takes.map(({ scope, slot }) => {
      const context = scope && this.#context(scope);
      return context?.what === 'scope' ? [constant(context), constant(slot)] : null;
    });
    const held = takes.map(({ level, slot }, n) => {
      const caught = slot === CAUGHT && f.catches?.get(f.inner - 1 - level);
      if (caught) return caught.epoch === this.#epoch ? caught.node : undefined;
      return places[n] && this.#heldAt(...places[n]);
    });
    if (!held.every((node) => node && node.v !== OTHER && (!isCode(node.v) || this.#eyes.isWritten(node.v)))) {
      // `function f() {}` is made at the beginning of a block, before the variables behind it have a value.
      const isEarly = !isLate && takes.every((one, n) => one.isFixed && !(held[n] && isCode(held[n].v)));
      return isEarly ? { ...constant(v), isEarly } : null;
    }
    const valueOf = (node, n) => {
      if (node.op) return node; // What was caught
      return takes[n].isFixed && isCode(node.v) ? constant(node.v) : this.#load(...places[n], node.v);
    };
    const values = held.flatMap((node, n) => (takes[n].isWritten ? [] : [valueOf(node, n)]));
    if (takes.some(({ isWritten }, n) => isWritten && !places[n])) return null;
    const changes = takes.flatMap(({ name, isWritten }, n) => (isWritten ? [{ name, place: places[n] }] : []));
    if (!changes.length) return this.#made(f, { name: 'fresh', kind: 'closure', args: [constant(v), ...values] }, v);
    return { ...this.#given(v, 'a function that changes variables'), changes, values };
  }
  // A function that was made before its variables had values has them when it is called or handed on.
  #late(f, node) {
    for (let from = node; from; from = from.op === 'cell' ? from.from : null)
      if (from.isEarly) return (from.late ??= this.#withVariables(f, node.v, true)) ?? node;
    return node;
  }
  // A function of the language gets functions that change variables of the one that calls it. These lie in an object as
  // long as the call goes on: gives the arguments with it, and what is to be done when the call is over.
  #inBoxes(f, name, args) {
    // Two of them would change the same variables in two objects.
    if (!callsAtOnce(name) || args.filter((node) => node.changes).length !== 1) return [args, null];
    const node = args.find((arg) => arg.changes);
    const box = this.#made(
      f,
      { name: 'fresh', kind: 'object', args: [] },
      new Ref(BOXES + ++this.#serial, 'object', ''),
    );
    for (const { name: key, place } of node.changes)
      this.#store(box, constant(key), this.#load(...place, this.#heldAt(...place).v));
    const about = { name: 'fresh', kind: 'closure', args: [constant(node.v), ...node.values, box] };
    const given = args.map((arg) => (arg === node ? this.#made(f, about, node.v) : arg));
    const isOver = () => {
      for (const { name: key, place } of node.changes) {
        const { v } = this.#heldAt(...place);
        const cell = this.#place(box, constant(key));
        const out = { op: 'cell', args: [box, constant(key)], v, cell, isNew: true, serial: ++this.#serial };
        this.#store(...place, out);
      }
    };
    return [given, isOver];
  }
  // A property. The length of an array follows from what was put into it.
  #read(f, object, key, v) {
    if (f.returned && isSame(f.returned.v, v)) return f.returned; // A getter of the script
    // Anything else is the length of another object than the one that is known here.
    if (key.v === 'length' && typeof v === 'number' && v >= 0 && this.#lengths.has(object.v?.id))
      this.#lengths.set(object.v.id, v);
    const isLetter = this.precise && isText(object.v) && Number.isInteger(key.v) && typeof v === 'string';
    return (isLetter && this.#letters(object, key, v)) || this.#load(object, key, v);
  }

  // `{ get v() { … }, set v(w) { … } }`: V8 hands the object, the name and both functions to its runtime, and later
  // runs them without a call. They are kept like two methods, see src/accessors.js. Behind a name that is worked out
  // each function comes alone, and how many parameters it has tells which one it is.
  #getsAccessor(object, key, ...given) {
    const attributes = given.pop();
    const isOne = ({ v }) => v === null || (v instanceof Ref && v.what === 'function');
    if (!(object.v instanceof Ref) || attributes.v !== 0 || !given.every(isOne)) return;
    const [first, second] = given;
    const isSetter = !second && this.#paramsOf(first.v) === 2; // With `this`
    const both = second ? given : isSetter ? [constant(null), first] : [first, constant(null)];
    if (typeof key.v !== 'string' || (!second && this.#paramsOf(first.v) === undefined)) {
      this.#eyes.lost?.('an accessor', first);
      return;
    }
    for (const [n, kind] of ['get', 'set'].entries()) {
      if (both[n].v === null) continue;
      this.#accessors.set(this.#place(object, accessorKey(kind, key)), both[n].v);
      this.#store(object, accessorKey(kind, key), both[n]);
    }
    this.#literals.get(object.v.id)?.(key.v);
  }
  #paramsOf({ about }) {
    return [...this.#codes.values()].find((c) => `${c.script}:${c.start}` === about)?.params;
  }
  // The same for Object.defineProperty(object, 'v', { get, set }) and object.__defineGetter__('v', get), which stay the
  // calls that they are.
  #definesAccessor(name, receiver, args) {
    const [object, key, about] = name === 'defineProperty' ? args : [receiver, ...args];
    const [, only] = /^__define(Get|Set)ter__$/.exec(name) ?? [];
    if (!(object?.v instanceof Ref) || !(about?.v instanceof Ref) || !(only || name === 'defineProperty')) return;
    if (!primitive(key.v) || typeof key.v === 'symbol') return;
    if (!only && (this.heldAt(about.v.id, 'get') ?? this.heldAt(about.v.id, 'set')) === undefined)
      this.#withoutAccessor(object, key);
    for (const kind of ['get', 'set']) {
      if (only && only.toLowerCase() !== kind) continue;
      const node = only ? about : this.#heldNow(about.v.id, kind)?.node;
      const v = only ? about.v : this.heldAt(about.v.id, kind)?.v;
      if (!isCode(v)) continue;
      const cell = this.#place(object, accessorKey(kind, key));
      this.#accessors.set(cell, v);
      if (node) this.#cells.set(cell, { node, epoch: this.#epoch, at: this.steps });
    }
  }
  #withoutAccessor(object, key) {
    if (!this.#accessors.size || !(object.v instanceof Ref) || typeof key.v === 'symbol') return;
    for (const kind of ['get', 'set']) this.#accessors.delete(this.#place(object, accessorKey(kind, key)));
  }
  #gets(f, object, key) {
    f.set = { by: f.last, object, args: [] };
    // What a class has under a name of V8's own are the values of its fields, as one function.
    if (this.#isForCode && object.itself && key.v === null) {
      f.pending = constant;
      return;
    }
    this.#callsAccessor(f, 'get', object, key, []);
    const isStep = this.#eyes.isAccess?.(object);
    f.pending = (v) => (isStep ? this.#accessed(f, GETS, [object, key], v) : this.#read(f, object, key, v));
  }
  // `object.key = value`, which runs the setter if there is one, and the same in a literal or a class, which does not.
  #assign(f, object, key, node) {
    f.set = { by: f.last, object, args: [node] };
    const isKnown = this.#callsAccessor(f, 'set', object, key, [node]);
    if (this.#eyes.isAccess?.(object))
      f.pending = () => {
        this.#accessed(f, SETS, [object, key, node], undefined);
        // What a setter wrote shows by itself.
        this.#apart(() => !isKnown && this.#store(object, key, node));
        return constant(OTHER);
      };
    else if (key.v === null)
      this.#apart(() => this.#store(object, key, node)); // The fields of a class, see #gets()
    else if (!isKnown && !this.#isPush(object, key)) this.#store(object, key, node);
    else if (!isKnown) this.#push(object, [node]);
  }
  // `list[list.length] = v` is what push() does.
  #isPush({ v: list }, key) {
    if (list?.what !== 'Array' || key.v !== this.#lengths.get(list.id) || !this.#isForCode) return false;
    const held = this.#heldNow(list.id, 'length')?.node;
    const length = key.from ?? key;
    return !!held && (length.of ?? length) === held;
  }
  // What is noted here is no part of the instruction.
  #apart(note) {
    const was = this.isAside;
    this.isAside = true;
    note();
    this.isAside = was;
  }
  // A step of the program, like a call.
  #accessed(f, name, args, v) {
    const node = { op: 'call', name, args, callee: constant(OTHER), v, pure: false, serial: ++this.#serial };
    this.#eyes.call?.(node, f);
    return node;
  }
  #defineOwn(object, key, node) {
    this.#withoutAccessor(object, key);
    this.#store(object, key, node);
  }
  // Whether to read or write a property is to call a function of the script, which then is the call of this bytecode.
  #callsAccessor(f, kind, object, key, args) {
    if (!this.#accessors.size || !(object.v instanceof Ref) || typeof key.v === 'symbol') return false;
    const place = accessorKey(kind, key);
    const v = this.#accessors.get(this.#place(object, place));
    if (!v) return false;
    f.call = { callee: this.#load(object, place, v), receiver: object, args, name: '' };
    // One that was not seen to run, such as a function of the browser: then the write is all that is known.
    if (kind === 'set')
      f.pending = () => {
        if (!f.entered) this.#store(object, key, args[0]);
        return constant(OTHER);
      };
    return true;
  }
  // A built-in function that was bound: `see()` is `a.join('-')` after `see = a.join.bind(a, '-')`. An object stays the
  // same until the call. What another instruction calculated and bound is not known here, nor what an input decided.
  #withoutBind([callee, ...args], on, isLookedUp) {
    const made = callee.v instanceof Ref && callee.v.what === 'bound' && this.#bound.get(callee.v.id);
    if (!made || isLookedUp(callee) || !/^(native|bound)$/.test(made.target.v?.what)) return [[callee, ...args], on];
    const isNow = made.epoch === this.#epoch;
    if (!isNow && !made.isFixed) return [[callee, ...args], on];
    const [given, ...first] = made.args.map((node) => (isNow ? node : constant(node.v)));
    const self = !given || given.v === null ? constant(undefined) : given; // `fromCharCode.bind(null)` needs none
    // `f = call.bind(join)` is join with the first argument for `this`.
    const isCall = made.target.v.about === 'call' && /^(native|bound)$/.test(self.v?.what);
    const [target, receiver, ...passed] = isCall
      ? [self.v, first[0] ?? args.shift() ?? constant(undefined), ...first.slice(1)]
      : [made.target.v, self, ...first];
    return this.#withoutBind([constant(target), ...passed, ...args], receiver, isLookedUp);
  }
  #callOf(f, target, receiver, names, isSpread = false) {
    const args = names.map((r) => this.#get(f, r));
    this.#call(f, this.#get(f, target), receiver, args, isSpread);
  }
  // `ofList`: the last argument is a list, and its entries are what is passed.
  #call(f, called, on, given, ofList) {
    const isAtOnce = called.v?.what === 'native' && callsAtOnce(called.v.about);
    const late = [called, ...given].map((node, n) =>
      !n || isAtOnce ? withoutMaking(this.#late(f, node)) : this.#late(f, node),
    );
    const isSpread = ofList && this.#isForCode;
    // A function that was looked up by a name from somewhere is not known by what it was this time.
    const isLookedUp = (node) => (node.op === 'cell' && node.args[1].op !== 'const') || !!this.#eyes.isChosen?.(node);
    const [callee, receiver, ...passed] = isSpread
      ? [late[0], on, ...late.slice(1)]
      : withoutCall(...this.#withoutBind(late, on, isLookedUp), isLookedUp);
    const lookedUp = isLookedUp(callee);
    const native = callee.v instanceof Ref && callee.v.what === 'native';
    const name = native ? callee.v.about : '';
    const [args, isOver] = native ? this.#inBoxes(f, name, passed) : [passed, null];
    f.call = { callee, receiver, args, name, ...(ofList && { isSpread: true }) };
    if (native) this.#makesCode(callee, receiver, args);
    const newest = this.#newest;
    const nodeOf = (v) => {
      if (native) this.#workedOut(v, [receiver, ...args], newest);
      const passes = /^(apply|call)$/.test(name); // It is as pure as the function it runs
      this.#ranUnseen(f, native && passes ? receiver.v : callee.v);
      // log() of the console, or round() of a Temporal.PlainTime. Every function of Math gives a number.
      const isNamesake = native && Object.hasOwn(Math, name) && typeof v !== 'number' && v !== OTHER;
      const pure =
        native &&
        !lookedUp &&
        !isNamesake &&
        PURE.test(name) &&
        (!passes || (receiver.op === 'const' && isPure(receiver.v)));
      const node = {
        op: 'call',
        args: [receiver, ...(isSpread ? spreadLast(args) : args)],
        callee,
        v,
        name: name || 'a function',
        isNamesake,
        pure,
        serial: ++this.#serial,
      };
      if (native && (lookedUp || !(pure || TAKES_NOTHING.test(name)))) this.#deleted = this.steps;
      const was = this.lengthOf(receiver.v);
      if (native && !/^(push|pop)$/.test(name)) this.#eyes.takes?.([receiver, ...args]);
      if (native) this.#resized(name, receiver.v, valuesOf(args), v, ofList ? undefined : args.length);
      // What it holds now depends on how much was in the list, also if the script made it out of constants.
      if (isSpread && native && !node.pure && receiver.v instanceof Ref) this.#worked.add(receiver.v.id);
      if (native && v !== OTHER && this.#isForCode) this.#definesAccessor(name, receiver, args);
      const isFixedHere = (n) => (n.op === 'const' || n.v instanceof Ref) && !this.#eyes.isGiven?.(n);
      if (native && name === 'bind' && v instanceof Ref)
        this.#bound.set(v.id, {
          epoch: this.#epoch,
          target: receiver,
          args,
          isFixed: [receiver, ...args].every(isFixedHere),
        });
      this.#eyes.call?.(node, f);
      const isCut = native && !lookedUp && !isSpread && name === 'splice' && this.#cutOff(receiver, args, was);
      const changed = native && !isCut ? writtenBy(name, receiver, args) : [];
      for (const id of changed) this.#rewritten.set(id, this.steps);
      if (changed.length) this.#eyes.rewrote?.(node, changed);
      isOver?.();
      return node;
    };
    f.failed = () => nodeOf(OTHER);
    f.pending = (v) => {
      if (f.returned && isSame(f.returned.v, v)) return f.returned;
      if (isSpread) {
        // How many arguments these are is another number the next time, so that none is followed by itself.
        if (native && this.#patterns.size) this.#loseIndex([receiver, ...args, ...this.entriesOf(args.at(-1))]);
        return nodeOf(v);
      }
      if (native && !lookedUp && this.#maps.has(receiver.v?.id)) {
        const entry = this.#ofMap(name, receiver, args, v);
        if (entry) return entry;
      }
      const list =
        !lookedUp && receiver.v instanceof Ref && this.#lengths.has(receiver.v.id) ? receiver.v.id : undefined;
      if (native && list !== undefined && name === 'push') return this.#push(receiver, args, v);
      if (native && list !== undefined && name === 'pop') return this.#pop(receiver, v);
      if (native && list !== undefined && name === 'splice') {
        const taken = this.#splice(f, receiver, args, v);
        if (taken) return taken;
      }
      if (native && list !== undefined && MOVES.test(name) && this.#eyes.isOwnList?.(receiver.v)) {
        const gave = this.#move(f, name, receiver, args, v);
        if (gave) return gave;
      }
      if (native && list !== undefined && name === 'at' && Number.isInteger(args[0]?.v)) {
        const at = this.#fromEnd(f, receiver, args[0], this.#lengths.get(list));
        if (at) return this.#load(receiver, at, v);
      }
      if (native && name === 'subarray' && v instanceof Ref) this.#eyes.part?.(receiver.v, args[0]?.v, v);
      if (native && !lookedUp && name === 'imul') return { op: 'imul', args, v };
      if (native && !lookedUp && BYTES[name]) {
        const read = this.#ofBytes(BYTES[name], receiver, args, v);
        if (read) return read;
      }
      if (native && !lookedUp && /^(exec|match)$/.test(name)) {
        const [expression, text] = name === 'exec' ? [receiver, args[0]] : [args[0], receiver];
        const found = this.#found(name, expression, text, v);
        if (found) return found;
      }
      // Any other search moves its lastIndex as well, and nobody says where to.
      if (native && this.#patterns.size) this.#loseIndex([receiver, ...args]);
      // A program can be kept in a text. `charCodeAt.call(text, n)` reads it as well.
      const isBorrowed = name === 'call' && receiver.v?.what === 'native' && !isLookedUp(receiver) && args.length > 0;
      const [method, text, given] = isBorrowed ? [receiver.v.about, args[0], args.slice(1)] : [name, receiver, args];
      if (native && !lookedUp && isText(text.v)) {
        const read = this.#ofText(f, method, text, given, v);
        if (read) return read;
      }
      return nodeOf(v);
    };
  }
  // A Map with numbers as its keys that remembers what was decoded from the program, see src/remembered.js: the same as
  // a list. Null for any other, whose calls stay calls.
  #ofMap(name, map, [key, node], v) {
    if (!(Number.isInteger(key?.v) && key.v >= 0) || !this.#eyes.isMemory?.(map.v)) return null;
    if (name === 'get') return this.#load(map, key, v);
    if (name === 'has') return { op: 'in', args: [key, map], v };
    if (name !== 'set' || !node) return null;
    this.#store(map, key, node);
    return map;
  }
  // A number that a DataView reads out of a buffer, put together from its bytes. Only for a program: what the VM works
  // on can be written in ways that nobody sees here, so there it stays a call.
  #ofBytes({ size, as }, view, [at, little], v) {
    if (
      !primitive(at?.v) ||
      !(at?.v >= 0) ||
      (little && !primitive(little.v)) ||
      typeof v !== 'number' ||
      !this.#eyes.isProgram?.(view.v)
    )
      return null;
    const bytes = Array.from({ length: size }, (_, n) => {
      const shift = 8 * (little?.v ? n : size - 1 - n);
      const byte = this.#load(view, plus(at, n), (v >>> shift) & 255);
      return shift ? this.#two('<<', byte, constant(shift)) : byte;
    });
    const whole = bytes.reduce((a, b) => this.#two('|', a, b));
    return as ? { op: as, args: [whole], v } : whole;
  }
  #learn(expression, pattern) {
    if (/[gy]/.test(pattern?.flags) && expression instanceof Ref) this.#patterns.set(expression.id, pattern);
  }
  #loseIndex(nodes) {
    for (const node of nodes) {
      const pattern = this.#patterns.get(node?.v?.id);
      if (pattern) pattern.isLost = true;
    }
  }
  // What a regular expression finds in a program, from its `lastIndex` on: each piece letter by letter. Null if nobody
  // knows what it looks for or where it begins.
  #found(name, expression, text, v) {
    const { id } = expression?.v ?? {};
    const pattern = this.#patterns.get(id);
    if (!pattern || pattern.isLost || typeof text?.v !== 'string' || !this.#eyes.isProgram?.(text.v)) return null;
    if (name === 'match' && pattern.flags.includes('g')) return null; // Finds all of them
    const from = this.#cells.get(`${id}.lastIndex`)?.node ?? constant(0);
    const own = new RegExp(pattern.source, `${pattern.flags.replace('d', '')}d`);
    own.lastIndex = from.v;
    const found = own.exec(text.v);
    if (!found || !(v instanceof Ref) || Number(v.about) !== found.length) return null;
    this.#eyes.finds?.(id, text.v);
    const { groups: places = {}, ...listed } = found.indices;
    const lettersOf = (all, where) => {
      const pieces = Object.entries(all).map(([n, piece]) => {
        const letters = piece && this.#letters(text, plus(from, where[n][0] - from.v), piece);
        return [Number.isNaN(Number(n)) ? n : Number(n), letters];
      });
      return new Map(pieces.filter(([, letters]) => letters));
    };
    const named = lettersOf(found.groups ?? {}, places);
    this.#matches.set(v.id, { pieces: lettersOf([...found], listed), named, epoch: this.#epoch });
    this.#store(constant(expression.v), constant('lastIndex'), plus(from, own.lastIndex - from.v));
    // Not told as a call: to read the program is nothing that the program does.
    return { op: 'call', name: 'fresh', kind: 'array', args: [], pure: false, v, serial: ++this.#serial };
  }
  // The number of a letter of a text. V8 says what it is, also where only the beginning of the text is known.
  #char(text, at, v) {
    if (typeof text.v === 'string' && !Number.isNaN(v) && text.v.charCodeAt(at.v) !== v) this.#long.refute(text.v);
    const node = { op: 'cell', as: 'char', args: [text, at], v, cell: this.#place(text, at), serial: ++this.#serial };
    this.#eyes.load?.(node, text, at);
    return node;
  }
  // What a function gives that takes letters out of a text, or null. With `precise` all of them are one and the same:
  // the numbers of the letters, put together again.
  #ofText(f, name, text, args, v) {
    const isFromEnd =
      this.precise &&
      Number.isInteger(args[0]?.v) &&
      (name === 'at' || (/^(slice|substr)$/.test(name) && args[0].v < 0));
    const place = isFromEnd ? this.#fromEnd(f, text, args[0], text.v.length) : null;
    if (name === 'at' && !place) return null;
    const at = place ?? args[0] ?? constant(0);
    if (at.v === OTHER) return null;
    if (name === 'charCodeAt')
      return (this.precise && at.v === 0 && !Number.isNaN(v) && numberOf(text)) || this.#char(text, at, v);
    if (!this.precise || !Number.isInteger(at.v) || at.v < 0) return null;
    if (name === 'codePointAt') {
      if (!(v < 0xd800 || (v > 0xdfff && v < 0x10000))) return null;
      return (at.v === 0 && numberOf(text)) || this.#char(text, at, v);
    }
    const isPiece = /^(charAt|at|slice|substring|substr)$/.test(name);
    // Where a piece ends has to follow from where it begins: a fixed number of letters behind it.
    const isFar = args[1] && !/^(charAt|at)$/.test(name) && (name === 'substr' ? args[1].op !== 'const' : gap(args[0], args[1]) !== v?.length); // prettier-ignore
    if (!isPiece || typeof v !== 'string' || isFar) return null;
    if (args.length < 2 && !/^(charAt|at)$/.test(name)) return null;
    // Behind the last letter `at` gives no text at all.
    if (name === 'at' && args[0]?.v >= 0) this.#asks(f, '<', at, this.#load(text, LENGTH, text.v.length));
    return this.#letters(text, at, v);
  }
  // `at(-1)` and `slice(-2, …)` count from the end. Null if nobody knows where that is, or if it lies before the first.
  #fromEnd(f, holder, at, length) {
    if (at.v < 0 && !(length + at.v >= 0)) return null;
    // The call is right for every input, but only what was seen of a list can be given by it.
    const isSeen = () => isText(holder.v) || [...Array(length).keys()].every((n) => this.peek(holder.v.id, n));
    if (at.op !== 'const' && this.#eyes.isInput?.(at, holder) && isSeen()) return null;
    this.#asks(f, '===', at, this.#two('|', at, constant(0))); // Of 1.5 and of undefined it takes the whole part
    this.#asks(f, '<', at, constant(0));
    if (at.v >= 0) return at;
    const place = this.#two('+', this.#load(holder, LENGTH, length), at);
    this.#asks(f, '<', place, constant(0));
    return place;
  }
  // What V8 does here hangs on this comparison, as if the script had a branch for it.
  #asks(f, op, a, b) {
    if (a.op === 'const') return;
    const is = { op, args: [a, b], v: calculate(op, a.v, b.v) };
    this.#eyes.branch?.({ op: '!', args: [is], v: !is.v }, !is.v, f, f.last);
  }
  #letters(text, at, v) {
    if (!v || v.length > MOST_LETTERS) return null;
    if (at.v === 0 && v.length === 1 && numberOf(text)) return text;
    return [...v.split('').keys()]
      .map((n) => letterOf(this.#char(text, plus(at, n), v.charCodeAt(n))))
      .reduce((a, b) => ({ op: '+', args: [a, b], v: a.v + b.v }));
  }
  // How long lists are after a function of the language. `on` is its `this`, `count` how many arguments it got, or
  // undefined if nobody knows. push() and pop() on a list that is known are followed entry by entry.
  #resized(name, on, given, v, count) {
    if (/^(apply|call)$/.test(name)) return this.#resizedFor(name, on, given, v);
    const before = this.#lengths.get(on?.id);
    if (before !== undefined && RESIZES.test(name)) {
      const now = lengthAfter(name, before, v, count);
      if (now === undefined) this.#lengths.delete(on.id);
      else this.#lengths.set(on.id, now);
    }
    const [first, key] = given;
    const isInside = typeof key === 'number' && key >= 0 && key < this.#lengths.get(first?.id);
    const isPut = name === 'defineProperty' || (name === 'set' && given.length > 2); // Reflect.set()
    if (/^(assign|defineProperties)$/.test(name) || (isPut && !isInside)) this.#lengths.delete(first?.id);
    // `[1].forEach([].push, list)`: a function that no trace shows is called with what is given here.
    if (given.some(isUnseenCode)) for (const one of given) this.#losesLength(one);
  }
  // f.call(on, …), f.apply(on, all) and Reflect.apply(f, on, all). What a function of the script does is seen.
  #resizedFor(name, self, given, v) {
    const [f, on, ...rest] = isCode(self) ? [self, ...given] : given;
    if (!isUnseenCode(f)) return;
    if (f.what === 'bound') return void [f, on, ...rest].forEach((one) => this.#losesLength(one));
    if (name === 'call') return this.#resized(f.about, on, rest, v, rest.length);
    const all = rest[0] ?? null;
    const values = all === null ? [] : [0, 1, 2].map((n) => this.heldAt(all.id, n)?.v);
    this.#resized(f.about, on, values, v, all === null ? 0 : this.lengthOf(all));
  }
  // Nobody knows how long a list is now, or one that was bound to a function.
  #losesLength(v) {
    this.#lengths.delete(v?.id);
    if (v?.what === 'bound') for (const node of this.#bound.get(v.id)?.args ?? []) this.#lengths.delete(node?.v?.id);
  }
  // `list.splice(list.length - 3, 1, x)`: how many entries lie behind the place is a number of the code, so each one is
  // followed to where it goes, as push() and pop() are. Null for any other form, and if an entry was never seen.
  // What only takes the end off is followed by #cutOff().
  #splice(f, list, [start, count, ...put], v) {
    const was = this.lengthOf(list.v);
    const isLength = (a) => a.op === 'cell' && a.args[0].v === list.v && a.args[1].v === 'length' && a.v === was;
    const end = fromEnd(start, isLength);
    if (!Number.isInteger(count?.v) || count.v < 0 || !(end > 0) || end > Math.min(was, MOST_MOVED) || count.v > end)
      return null;
    if (count.op === 'const' && !put.length && count.v === end) return null;
    const held = Array.from({ length: end }, (_, n) => this.heldAt(list.v.id, was - end + n));
    // What a function of the language wrote there is not known, see #rewritten.
    if (!(v instanceof Ref) || held.some((one) => !one || one.isOver)) return null;
    this.#eyes.onlyFor?.(count);
    const before = this.#load(list, LENGTH, was);
    const at = (n) => plus(before, n - end);
    const all = held.map((one, n) => this.#load(list, at(n), one.v));
    [...put, ...all.slice(count.v)].forEach((node, n) => {
      if (node !== all[n]) this.#store(list, at(n), node);
    });
    if (put.length !== count.v) this.#store(list, LENGTH, plus(before, put.length - count.v));
    return this.#newList(f, v, all.slice(0, count.v));
  }
  // A list that the instruction made itself is as long for every input, so what these do to it is done to what is known
  // of its entries. Null if one of them, or a place that is given, is not known.
  #move(f, name, list, args, v) {
    const length = this.lengthOf(list.v);
    if (length > MOST_MOVED) return null;
    const held = Array.from({ length }, (_, n) => this.heldAt(list.v.id, n));
    const isPlace = (node) => node === undefined || (node.op === 'const' && Number.isInteger(node.v));
    const places = name === 'splice' ? args.slice(0, 2) : name === 'fill' ? args.slice(1) : [];
    if (held.some((one) => !one || one.isOver) || !places.every(isPlace)) return null;
    if (name === 'splice' && (args.length < 2 || !(v instanceof Ref))) return null;
    const all = held.map((one, n) => this.#load(list, constant(n), one.v));
    const now = [...all];
    const gave =
      name === 'splice' ? now.splice(args[0].v, args[1].v, ...args.slice(2))
      : name === 'fill' ? now.fill(args[0] ?? constant(undefined), ...places.map((node) => node.v))
      : now[name](...args); // prettier-ignore
    now.forEach((node, n) => node !== all[n] && this.#store(list, constant(n), node));
    if (now.length !== length) this.#store(list, LENGTH, constant(now.length));
    if (name === 'splice') return this.#newList(f, v, gave);
    return name === 'shift' ? (gave ?? constant(undefined)) : name === 'unshift' ? constant(gave) : list;
  }
  // A list that such a function gave. Nobody else has it yet, so what this stretch reads from it is what was taken.
  #newList(f, v, entries) {
    const list = this.#listOf(f, v, entries, entries);
    const now = { epoch: this.#written, at: this.steps };
    entries.forEach((node, n) => this.#cells.set(`${v.id}.${n}`, { node, ...now }));
    return list;
  }
  // `list.splice(list.length - n, n)` takes the end off a list, as n times pop() does. How long it is then is made of
  // how long it was. True if it is one.
  #cutOff(list, args, was) {
    const n = countOfEnd(
      args,
      (a) => a.op === 'cell' && a.args[0].v === list.v && a.args[1].v === 'length' && a.v === was,
    );
    if (!n || !(n.v >= 0 && n.v <= was) || was - n.v !== this.lengthOf(list.v)) return false;
    const before = this.#load(list, LENGTH, was);
    this.#lengths.set(list.v.id, was);
    this.#store(list, LENGTH, { op: '-', args: [before, n], v: was - n.v });
    return true;
  }
  /** What lies in a list now, as far as apply() passes it on. */
  entriesOf(list) {
    const length = Math.min(this.lengthOf(list?.v) ?? 0, MOST_PASSED);
    return Array.from({ length }, (_, n) => this.#heldIn(list, n));
  }
  /** What lies in a list now: { v, node } for each entry, null for one nobody saw. Null if its length is not known. */
  contentOf(object) {
    const length = this.lengthOf(object);
    if (length === undefined || length > MOST_HELD) return null;
    return Array.from({ length }, (_, n) => {
      const held = this.#heldNow(object.id, n);
      return held ? { v: held.node ? held.node.v : held.v, node: held.node } : null;
    });
  }
  /** How long a list is now, if that is known. */
  lengthOf(object) {
    return this.#lengths.get(object?.id);
  }
  #push(list, args, v) {
    const { id } = list.v;
    const length = typeof v === 'number' ? v - args.length : this.#lengths.get(id);
    const before = this.#lengthBefore(list, length);
    const { low } = before;
    const behind = (n) => (low && n ? withLow(plus(before, n), low) : plus(before, n));
    args.forEach((node, n) => this.#store(list, behind(n), node));
    const after = behind(args.length);
    this.#lengths.set(id, after.v);
    this.#store(list, LENGTH, after);
    return after;
  }
  #pop(list, v) {
    const { id } = list.v;
    const before = this.#lengthBefore(list, this.#lengths.get(id));
    if (!before.v) {
      this.#eyes.empty?.(before);
      return constant(undefined);
    }
    let last = plus(before, -1);
    const more = last.op === '+' && last.args[0].v !== undefined ? last.args[1].v : 0;
    const low = Math.max(before.low ?? 0, -more);
    if (this.#isForCode && last.op !== 'const' && low && !this.#stacks.has(id)) last = withLow(last, low);
    const node = this.#load(list, last, v);
    this.#store(list, LENGTH, last);
    return node;
  }
}
// The place of the first number behind this one, in a list that goes up.
function after(list, number) {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle] > number) high = middle;
    else low = middle + 1;
  }
  return low;
}
// The objects that a function of the language can write into. The trace does not show what it wrote, and the same value
// from another source looks as if nothing had happened.
const WRITES = /^(copyWithin|fill|reverse|set|shift|sort|splice|unshift)$/;
// `apply.call(f, self, list)` is `f.apply(self, list)`, wherever the script keeps `apply`: [callee, receiver, ...args].
function withoutCall([callee, ...args], receiver, isLookedUp) {
  const isNative = ({ v } = {}, name) => v instanceof Ref && v.what === 'native' && name.test(v.about);
  const isBoth = isNative(callee, /^call$/) && isNative(receiver, /^(apply|call)$/);
  if (!isBoth || !args.length || [callee, receiver].some(isLookedUp)) return [callee, receiver, ...args];
  return withoutCall([constant(receiver.v), ...args.slice(1)], args[0], isLookedUp);
}
// The functions of a list that call another one with every entry, from the first to the last.
const GOES_OVER = /^(every|filter|find|findIndex|flatMap|forEach|map|some)$/;
const WRITES_FIRST = /^(assign|defineProperty|defineProperties|deleteProperty|getRandomValues|set|setPrototypeOf)$/;
/** Whether a function of the language with this name writes into an object that it gets. */
export const isWriting = (name) => WRITES.test(name) || WRITES_FIRST.test(name);
/** The numbers of the objects that a function of the language with this name writes into. */
const RESIZES = /^(pop|push|shift|splice|unshift)$/;
const isUnseenCode = (v) => v instanceof Ref && /^(native|bound)$/.test(v.what);
const valuesOf = (nodes) => nodes.map((node) => node?.v);
function lengthAfter(name, before, v, count) {
  if (/^(push|unshift)$/.test(name)) return typeof v === 'number' ? v : undefined;
  if (/^(pop|shift)$/.test(name)) return Math.max(before - 1, 0);
  return v instanceof Ref && count !== undefined ? before - Number(v.about) + Math.max(count - 2, 0) : undefined;
}
function writtenBy(name, receiver, args) {
  // push() and pop() are followed entry by entry only where they are called on the list itself.
  const isWriter = ({ v } = {}) => v?.what === 'native' && (WRITES.test(v.about) || /^(push|pop)$/.test(v.about));
  const own = WRITES.test(name) ? [receiver] : [];
  if (WRITES_FIRST.test(name)) own.push(args[0]);
  if (/^(call|apply)$/.test(name) && isWriter(receiver)) own.push(args[0]);
  if (name === 'apply' && isWriter(args[0])) own.push(args[1]); // Reflect.apply()
  return own.flatMap((node) => (node?.v instanceof Ref ? [node.v.id] : []));
}
/** Whether it was found in memory under a name or a number that was calculated, also if that was some rounds ago. */
export const isLookedUp = (node) => (node.op === 'cell' ? node.args[1].op !== 'const' : !!node.isLookedUp);
// Written in the code, or read from a list of constants by a number that is written in the code. A part of a formula
// can stand in it many times, `h ^ h >>> 7` in a loop: each is asked once, or it takes twice as long every round.
const fixed = noteBook();
export const isFixed = (node) => {
  if (!node || node.op === 'const') return true;
  if (node.op === 'cell') return node.args[0].v?.what === 'Array' && isFixed(node.args[1]) && primitive(node.v);
  if (node.op === 'given' || node.op === 'reg' || node.op === 'call' || !node.args.length) return false;
  let is = fixed.get(node);
  if (is === undefined) fixed.set(node, (is = node.args.every(isFixed)));
  return is;
};
// The variables that a function copies its parameters into before it makes `arguments`: [[number, slot]].
const slotsOf = (list, end) =>
  list.slice(0, end).flatMap((i) => {
    const next = list[i.next];
    const [, number] = (i.name === 'Ldar' && /^a(\d+)$/.exec(i.operands[0])) || [];
    const isCopy = number !== undefined && next?.offset < end && /^StaCurrentContextSlot/.test(next.name);
    return isCopy ? [[Number(number), next.operands[0]]] : [];
  });
// The same the next time, also what lies in it.
const isFirm = (node) => isFixed(node) && (!(node?.v instanceof Ref) || isCode(node.v));
export const TYPES = ['number', 'string', 'symbol', 'boolean', 'bigint', 'undefined', 'function', 'object']; // V8's TestTypeOfFlags
const ASSIGN = constant(new Ref('assign', 'native', 'assign'));
const SLICE = constant(new Ref('slice', 'native', 'slice'));
// What `++` and `--` count by.
const oneFor = ({ v }) => constant(typeof v === 'bigint' ? 1n : 1);
const spread = (list) => ({ op: 'spread', args: [list], v: OTHER });
const spreadLast = (args) => [...args.slice(0, -1), spread(args.at(-1))];
const GLOBAL = constant(new Ref('global', 'scope', 'global'));
const pagedIn = new WeakMap(); // Records -> what #namesOfPage found, so that the next walk knows it from the beginning
/** What the walks until now found of the page, { page, names }, for one elsewhere. */
export const pageOf = (records) => ({ page: pagedIn.get(records)?.page?.v, names: pagedIn.get(records)?.names ?? [] });
/** What a walk elsewhere found of the page, for the next one here. */
export const givePage = (records, page, names) => pagedIn.set(records, { page: page && constant(page), names });
const LENGTH = constant('length');
// Functions that change an object and leave each name in it that was there.
const TAKES_NOTHING = /^(push|set|add|assign|fill)$/;
const CAUGHT = 2; // The place of `e` in the scope of `catch (e)`
const BOXES = 3e9; // Numbers of the objects that only the code has, behind those of all others
// a + 2 - 1 is a + 1: the top of a stack has to look the same however it was reached.
const NUMERIC = new Set(['-', '*', '/', '%', '**', '|', '^', '&', '<<', '>>', '>>>', 'neg', 'not', 'number', 'i8', 'u8', 'i16', 'u16', 'i32', 'u32']); // prettier-ignore
// Whether a value is a number whatever its inputs are, and not only this time.
export function isNumeric(node) {
  // A sum that a loop made has thousands of levels, nearly all of them on its left side.
  let sum = node;
  for (; sum.op === '+'; [sum] = sum.args) if (typeof sum.v !== 'number' || !isNumeric(sum.args[1])) return false;
  const { op, args, v } = sum;
  if (typeof v !== 'number') return false;
  if (op === 'const' || NUMERIC.has(op)) return true;
  return op === 'cell' && args[1].v === 'length' && (args[0].v?.what === 'Array' || isText(args[0].v));
}
/** Whether a sum has a part from memory that nothing proves to be a number, so that it could join texts as well. */
export const mayBeText = (node) => (node.op === '+' ? node.args.some(mayBeText) : isInMemory(node) && !isNumeric(node));
const isInMemory = ({ op, args }) => op === 'cell' && args[0].v instanceof Ref && args[0].v.what !== 'scope';
// Whether a place is counted from how long its list is. `end`: that length, if the instruction made the list longer.
const isFromEnd = (key, list, end) => {
  const base = key.op === '+' && key.args[1].op === 'const' ? key.args[0] : key;
  return base.op === 'cell' ? base.args[1].v === 'length' && base.args[0].v === list : !!end && base === end;
};
const longest = (a, end, v) => {
  const b = end.op === '+' && end.args.every(({ op }) => op === 'const') ? constant(end.v) : end;
  if (a.op === 'const' && b.op === 'const') return constant(v);
  // `max(max(n, 1), 2)` is `max(n, 2)`, or a loop that fills a list gives one around the other.
  const was = a.from?.isLongest ? a.from : a;
  if (was.isLongest && was.args[2].op === 'const' && b.op === 'const')
    return longest(was.args[1], constant(Math.max(was.args[2].v, b.v)), v);
  const args = [constant(undefined), a, b];
  return { op: 'call', name: 'max', args, callee: constant(OTHER), v, pure: true, serial: 0, isLongest: true };
};
const MOST_ENTRIES = 2 ** 32 - 1; // Of a list
// The place of an entry as a number, for `list['1']` too, or null for another field
function entryOf(key) {
  if (typeof key.v !== 'string') return Number.isInteger(key.v) ? key : null;
  const v = Number(key.v);
  if (!Number.isInteger(v) || v < 0 || v >= MOST_ENTRIES || String(v) !== key.v) return null;
  return key.op === 'const' ? constant(v) : { op: 'number', args: [key], v };
}
export function plus(node, n) {
  if (!n) return node;
  const [base, more] =
    node.op === '+' && node.args[1].op === 'const' && typeof node.args[1].v === 'number'
      ? [node.args[0], node.args[1].v]
      : [node, 0];
  const sum = more + n;
  return sum ? { op: '+', args: [base, constant(sum)], v: base.v + sum } : base;
}
// Whether everything that such a node can give goes into a typed array as it is, so that no conversion has to be said.
// That it was so when it was recorded proves nothing: an input was 30 and is 777 the next time.
function fits(node, kind) {
  if (node.op === 'const') return true;
  if (kind === 'f64') return isNumeric(node);
  const [from, to] = RANGES[kind] ?? [];
  const [least, most] = rangeOf(node);
  return from <= least && most <= to;
}
const RANGES = {
  ...{ i8: [-128, 127], u8: [0, 255], clamped: [0, 255], i16: [-32768, 32767], u16: [0, 65535] },
  ...{ i32: [-(2 ** 31), 2 ** 31 - 1], u32: [0, 2 ** 32 - 1], f32: [-(2 ** 24), 2 ** 24] }, // f32: whole numbers
};
const BITS = new Set(['|', '^', '<<', '>>', 'not', 'imul']);
// The least and the greatest of the whole numbers that it gives, or nothing if it can give others.
function rangeOf({ op, args }) {
  if (op === 'f32') return [];
  if (op in RANGES) return RANGES[op];
  if (op === '&') {
    const limit = args.find((a) => a.op === 'const' && a.v >= 0 && a.v < 2 ** 31);
    return limit ? [0, Math.trunc(limit.v)] : RANGES.i32;
  }
  if (BITS.has(op)) return RANGES.i32;
  if (op === '>>>') return RANGES.u32;
  const from = op === 'cell' && args[0].v instanceof Ref && args[0].v.what === 'typed' ? args[0].v.about : 'f32';
  return from === 'f32' ? [] : (RANGES[from] ?? []);
}
