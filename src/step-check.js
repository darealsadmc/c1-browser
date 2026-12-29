// Goes once through a trace of every step (engine/v8/steps.h) with plain values and no formulas. Every value that V8
// wrote down and that follows from the ones before is worked out here and compared, so no step is left unchecked, and
// it is much quicker than src/shadow.js. What comes out is an index: large programs go the same few ways again and
// again, and a formula has to be made only once for each.
//
// A stretch is what one function runs between two loop heads, without the functions it calls. Its way is which
// bytecodes it ran. Straight pieces of bytecode become JavaScript functions, since a trace runs each of them many
// thousand times.
import { outputsOf, ruleOf } from './bytecodes.js';
import { longTexts } from './long-texts.js';
import { CALC, OTHER, Ref, TWO, TYPES, codesOf, equal, isSame, stepsOf, typeOf } from './shadow.js';

const LONGEST = 40; // Instructions of one piece
const FIRST = 1 << 12; // Stretches there is room for at the beginning
const PROOF = 300; // Entries that have to fit before the reader begins again behind a hole
const MOST_ARGUMENTS = 300;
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

// How an instruction changes the registers `R` and the accumulator `a`, as JavaScript. `waits`: V8 says what comes out.
const known = (code = '') => ({ code });
const waits = (code = '') => ({ code, waits: true });
const FIXED = {
  LdaZero: known('a = 0;'),
  LdaUndefined: known('a = undefined;'),
  LdaNull: known('a = null;'),
  LdaTrue: known('a = true;'),
  LdaFalse: known('a = false;'),
  LdaTheHole: known('a = OTHER;'),
  LdaTdzHole: known('a = OTHER;'),
  Inc: known("a = typeof a === 'number' ? a + 1 : two('+', a, 1);"),
  Dec: known("a = typeof a === 'number' ? a - 1 : two('-', a, 1);"),
  Negate: known("a = one('neg', a);"),
  BitwiseNot: known("a = one('not', a);"),
  ToNumber: known("if (typeof a !== 'number') a = one('number', a);"),
  ToNumeric: known("if (typeof a !== 'number') a = one('number', a);"),
  ToBoolean: known("a = one('bool', a);"),
  ToBooleanLogicalNot: known("a = one('!', a);"),
  LogicalNot: known("a = one('!', a);"),
  TestNull: known("a = two('===', a, null);"),
  TestUndefined: known("a = two('===', a, undefined);"),
  TypeOf: known('a = typeOf(a);'),
  JumpLoop: known('a = OTHER;'),
};
const LEAVES = /^(PushContext|PopContext|Return|Jump|JumpConstant|ThrowReferenceErrorIfTdzHole|StaGlobal|SwitchOnSmiNoFeedback)$/; // prettier-ignore
const STORES =
  /^(SetNamedProperty|DefineNamedOwnProperty(InLiteral)?|SetKeyedProperty|DefineKeyedOwnProperty(InLiteral)?|StaInArrayLiteral)$/;
const ENDS = /^(Return|SuspendGenerator|Throw|ReThrow)$/;
const hasContext = (name) => /^(Lda|Sta)(Immutable)?(Current)?ContextSlot/.test(name);
const CALLS = /^(Call|Construct|InvokeIntrinsic)/;

function doingOf(i, program) {
  const { name, operands: o } = i;
  const at = (register) => `R[${program.slot(register)}]`;
  if (/^Star\d+$/.test(name)) return known(`${at(`r${name.slice(4)}`)} = a;`);
  const smi = name.endsWith('Smi') && name.slice(0, -3) in TWO;
  const op = TWO[smi ? name.slice(0, -3) : name];
  if (smi) return known(`a = typeof a === 'number' ? a ${op} (${o[0]}) : two('${op}', a, ${o[0]});`);
  if (op) {
    const numbers = "typeof x === 'number' && typeof a === 'number'";
    return known(`x = ${at(o[0])}; a = ${numbers} ? x ${op} a : two('${op}', x, a);`);
  }
  if (name in FIXED) return FIXED[name];
  if (name.startsWith('JumpIf') && !/^JumpIfForIn/.test(name)) return known();
  // After these comes the number of a context.
  if (/^Lda(Immutable)?(Current)?ContextSlot/.test(name)) return waits('S.varint();');
  if (/^Sta(Current)?ContextSlot/.test(name)) return known('S.varint();');
  if (LEAVES.test(name)) return known();
  if (STORES.test(name)) return known('a = OTHER;');
  if (name === 'LdaSmi') return known(`a = ${o[0]};`);
  if (name === 'Ldar') return known(`a = ${at(o[0])};`);
  if (name === 'Star') return known(`${at(o[0])} = a;`);
  if (name === 'Mov') return known(`${at(o[1])} = ${/^<(closure|context)>$/.test(o[0]) ? 'OTHER' : at(o[0])};`);
  if (name === 'LdaConstant') return known(`a = C[${o[0]}];`);
  if (name === 'ForInStep') return known(`${at(o[0])} = two('+', ${at(o[0])}, 1);`);
  if (name === 'TestTypeOf') return known(`a = two('===', typeOf(a), '${TYPES[o[0]]}');`);
  const outputs = outputsOf(i).map((r) => `${at(r)} = ${name === 'ToObject' ? 'a instanceof Ref ? a : ' : ''}OTHER;`);
  if (name === 'SuspendGenerator') outputs.push(`S.suspend(f, ${at(o[0])});`);
  if (name === 'ResumeGenerator') outputs.push('S.resume(f);');
  const code = outputs.join(' ');
  return ruleOf(name) === 'nothing' ? known(code) : waits(code);
}

// The bytecodes of a function, with a number for each register.
class Program {
  pieces = [];
  #slots = new Map();
  #steps = new Map();
  constructor(code, number) {
    this.code = code;
    this.number = number;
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
  step(offset) {
    let step = this.#steps.get(offset);
    if (step) return step;
    const i = this.code.at.get(offset);
    if (!i) throw new Error(`No bytecode at ${offset} of ${this.code.name || 'a function'}: the trace cannot be read`);
    const { name, next } = i;
    const isShort = /^Star\d+$/.test(name);
    step = { offset, next, isShort, moves: /^(Jump|Switch)/.test(name), ends: ENDS.test(name), ...doingOf(i, this) };
    if (isShort) step.slot = this.slot(`r${name.slice(4)}`);
    step.isLast = step.moves || step.ends || CALLS.test(name);
    this.#steps.set(offset, step);
    return step;
  }
  // The instructions from here to the next jump, call or loop head.
  piece(offset, number) {
    const steps = [this.step(offset)];
    const { code } = this;
    for (let last = steps[0]; !last.isLast && steps.length < LONGEST; steps.push(last)) {
      if (!code.at.has(last.next) || code.heads.has(last.next)) break;
      last = this.step(last.next);
    }
    return { run: compiled(steps, code.constants), number, isHead: code.heads.has(offset) };
  }
}

// One JavaScript function for these instructions. It goes on as long as the trace says that they ran one after
// another, and gives the last one. The header of such a step is 0, or 4 with a value behind it. V8 runs some short
// stores itself: then it is 16 or 20, and the step is the one after the store.
function compiled(steps, constants) {
  const lines = ['let h = 0, x, n = 1, skipped = false;', steps[0].code];
  const finish = (step) => (step.waits ? 'a = h & 4 ? S.value() : undefined;' : 'if (h & 4) a = S.check(a, S.value());'); // prettier-ignore
  const stop = (k) => `{ f.acc = a; f.last = L[${k}]; S.steps += n; return ${k}; }`;
  steps.slice(1).forEach((step, at) => {
    const k = at + 1;
    const before = steps[at];
    const canSkip = step.isShort && k + 1 < steps.length;
    const read = [
      'h = B[S.p];',
      'if ((h & 3) === 3) h = S.defined();',
      canSkip ? `if (h === 16 || h === 20) { S.p++; ${finish(before)} ${step.code} skipped = true; } else {` : '',
      `if (h !== 0 && h !== 4) ${stop(at)}`,
      `S.p++; n++; ${finish(before)}`,
      step.code,
      canSkip ? '}' : '',
    ];
    const isAfterSkip = before.isShort && at > 0;
    if (isAfterSkip) lines.push('if (skipped) {', 'skipped = false; n++;', step.code, '} else {', ...read, '}');
    else lines.push(...read);
  });
  lines.push(stop(steps.length - 1));
  const body = `return (S, f, R, a) => { const B = S.bytes; ${lines.join('\n')} };`;
  const given = { L: steps, C: constants, OTHER, Ref, two, one, typeOf };
  return new Function(...Object.keys(given), body)(...Object.values(given));
}

export class StepCheck {
  p = 0;
  steps = 0;
  compared = 0; // Values that both V8 and this gave
  odd = 0; // Those that were not the same
  holes = []; // { from, to, why } in bytes of the trace
  ways = []; // { program, first, count, steps }: `first` is the number of a stretch
  stretches = 0;
  way = new Uint32Array(FIRST); // Of each stretch,
  position = new Uint32Array(FIRST); // where it begins in the trace
  caller = new Uint32Array(FIRST); // and the stretch that called this function, or NO_CALLER
  #known = new Map();
  #programs = new Map();
  #codes;
  #long;
  #frames = [];
  #ghosts = 0;
  #texts = [];
  #objects = [];
  #words = new Map();
  #suspended = new Map();
  #pieces = 0;
  #double = new DataView(new ArrayBuffer(8));

  constructor(records, bytes = stepsOf(records)) {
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
    for (let unit = 128; ; unit *= 128) {
      b = bytes[this.p++];
      if (b === undefined) throw new Error(CUT);
      value += (b & 127) * unit;
      if (b < 128) return value;
    }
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
    if (!isText) {
      const what = this.#word();
      this.#objects[id] = new Ref(id, what, this.#word());
      return;
    }
    const length = this.varint();
    const units = new Uint16Array(this.varint());
    for (let n = 0; n < units.length; n++) units[n] = this.varint();
    const here = String.fromCharCode.apply(null, units);
    const whole = here.length === length ? here : this.#long.whole(here, length);
    this.#texts[id] = whole ?? Object.assign(new Ref(id, 'text', here), { length });
  }
  // Millions of objects have the same few names, so each name is kept once.
  #word() {
    const size = this.varint();
    const text = this.bytes.latin1Slice(this.p, this.p + size);
    this.p += size;
    if (!this.#words.has(text) && this.#words.size < 10_000) this.#words.set(text, text);
    return this.#words.get(text) ?? text;
  }

  #program(number) {
    if (!this.#programs.has(number)) {
      const code = this.#codes.get(number);
      if (!code) throw new Error('A function without its bytecodes: the trace cannot be read');
      this.#programs.set(number, new Program(code, this.#programs.size));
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
      const from = this.p;
      if (!goesOn) {
        this.#entry(from);
        continue;
      }
      try {
        this.#entry(from);
      } catch (error) {
        this.end();
        this.p = this.#nextPlace(from + 1);
        this.holes.push({ from, to: this.p, why: error.message });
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
      if (head % 4 === 1) this.#enter();
    }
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
      const i = top.at.get(top.next + zigzag(Math.floor(rest / 2)));
      if (!i) return false;
      if (hasContext(i.name)) this.varint();
      top.next = i.next;
      return true;
    }
    if (head % 4 === 2) return rest <= running.length && ((running.length -= rest), true);
    const code = this.#codes.get(this.varint());
    const given = this.varint();
    if (!code || given > MOST_ARGUMENTS) return false;
    running.length = Math.max(0, running.length - rest);
    running.push({ at: code.at, next: 0 });
    for (let n = given; n; n--) if (!this.#passValue()) return false;
    return true;
  }
  #passValue() {
    const kind = this.varint();
    if (kind === 5) this.varint();
    if (kind >= 4 && kind <= 7) this.varint();
    return kind <= 9;
  }
  #passDefinition() {
    const isText = this.varint();
    this.varint();
    if (isText) {
      this.varint();
      for (let n = this.varint(); n; n--) this.varint();
    } else for (let n = 0; n < 2; n++) this.p += this.varint();
    return isText < 2 && this.p <= this.bytes.length;
  }
  // Nothing more comes.
  end() {
    while (this.#frames.length) this.#close(this.#frames.pop());
    this.#ghosts = 0;
    return this;
  }

  #enter() {
    this.#endFinished();
    const program = this.#program(this.varint());
    const R = [];
    for (let n = 0, size = this.varint(); n < size; n++) R[program.parameter(n)] = this.value();
    for (let n = 0; n < program.size; n++) if (!(n in R)) R[n] = OTHER;
    const caller = this.#frames.at(-1)?.stretch ?? NO_CALLER;
    const frame = { program, R, acc: undefined, next: 0, last: null, ghosts: this.#ghosts, caller };
    Object.assign(frame, { stretch: NO_CALLER, begun: 0, one: 0, two: 0, count: 0 });
    this.#ghosts = 0;
    this.#frames.push(frame);
  }
  #leave(count) {
    for (let n = 0; n < count && this.#frames.length; n++) {
      if (this.#ghosts) this.#ghosts--;
      else {
        const gone = this.#frames.pop();
        this.#ghosts = gone.ghosts;
        this.#close(gone);
      }
    }
  }
  // Another function begins. One that has run its last bytecode did not call it; see Shadow.
  #endFinished() {
    const top = this.#frames.at(-1);
    if (!top?.last?.ends) return;
    const above = this.#ghosts;
    this.#leave(above + 1);
    this.#ghosts = top.ghosts + 1 + above;
  }

  // The first step of a piece: here a jump, a call or an error can have come before.
  #step(from, moved, hasValue) {
    const f = this.#frames.at(-1);
    if (!f) throw new Error('A step outside any function');
    const { last, program } = f;
    const offset = f.next + moved;
    const v = hasValue ? this.value() : undefined;
    const between = last && moved && !last.moves ? program.step(f.next) : null;
    const isStored = between?.isShort && between.next === offset;
    if (last && moved && !last.moves && !isStored) f.acc = v;
    else if (last?.waits) f.acc = v;
    else if (hasValue) f.acc = last ? this.check(f.acc, v) : v;
    if (isStored) f.R[between.slot] = f.acc;
    let piece = program.pieces[offset];
    if (!piece) {
      piece = program.pieces[offset] = program.piece(offset, ++this.#pieces);
      while (f.R.length < program.size) f.R.push(OTHER);
    }
    if (piece.isHead || f.stretch === NO_CALLER) {
      this.#close(f);
      this.#open(f, from);
    }
    const before = this.steps;
    const ran = piece.run(this, f, f.R, f.acc);
    f.next = f.last.next;
    f.count += this.steps - before;
    const part = piece.number * 64 + ran;
    f.one = Math.imul(f.one ^ part, 0x01000193);
    f.two = (Math.imul(f.two + part, 0x9e3779b1) ^ (f.two >>> 15)) | 0;
  }

  #open(f, from) {
    const n = this.stretches++;
    if (n === this.way.length)
      for (const name of ['way', 'position', 'caller']) {
        const more = new Uint32Array(n * 2);
        more.set(this[name]);
        this[name] = more;
      }
    this.position[n] = from;
    this.caller[n] = f.caller;
    Object.assign(f, { stretch: n, one: f.program.number, two: f.program.number, count: 0 });
  }
  #close(f) {
    if (f.stretch === NO_CALLER) return;
    const key = (f.one >>> 0) * 0x200000 + (f.two >>> 11);
    let way = this.#known.get(key);
    if (way === undefined) {
      way = this.ways.push({ code: f.program.code.number, first: f.stretch, count: 0, steps: f.count }) - 1;
      this.#known.set(key, way);
    }
    this.ways[way].count++;
    this.way[f.stretch] = way;
  }

  // A generator or an async function stops, and later goes on in a new frame with the registers it had.
  suspend(f, generator) {
    if (!this.#suspended.has(f.program)) this.#suspended.set(f.program, new Map());
    this.#suspended.get(f.program).set(generator instanceof Ref ? generator.id : f, [...f.R]);
  }
  resume(f) {
    const all = this.#suspended.get(f.program);
    // Only certain when no other one waits.
    if (all?.size !== 1) return;
    const [[id, kept]] = all;
    kept.forEach((v, n) => {
      if (f.R[n] === OTHER) f.R[n] = v;
    });
    all.delete(id);
  }
}
