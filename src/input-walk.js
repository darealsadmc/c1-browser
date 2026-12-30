// Where an input went, for every step of a trace: whether it reached a counter of the interpreter, its program, or the
// choice of an instruction. The whole walk knows this (src/from-input.js, src/unproven-numbers.js), and needs most of
// its time for formulas. Here the index runs with plain values, and each register and each place carries two answers:
//
//   input     whether something that came in is in it
//   unproven  whether it could be something else than a number, so that `k++` is `+k + 1`
//
// Each is NO, YES or PERHAPS. PERHAPS is what nobody saw: a built-in function changed the object, the links
// (src/links.js) are not certain who wrote last, or something was stored where only V8 can look. A NO is as certain as
// the links are. What an input only decides, by a branch, is not followed, here as in the whole walk.
import { isOfLanguage } from './language-functions.js';
import { Links, MAYBE } from './links.js';
import { joinCopies } from './same-code.js';
import { codesOf, isCode, makesCode, Ref } from './shadow.js';
import { isStandard } from './standard.js';

export const [NO, YES, PERHAPS] = [0, 1, 2];
const of = (input, unproven) => input | (unproven << 2);
const NUMBER = of(NO, NO); // A number of the code
const PLAIN = of(NO, YES); // Something else of the code
const GIVEN = of(YES, YES);
const UNKNOWN = of(PERHAPS, PERHAPS);
const SAID = of(PERHAPS, YES); // V8 says it, and nobody saw where it came from
const inputOf = (mark) => mark & 3;
const unprovenOf = (mark) => (mark >> 2) & 3;
// It was read out of an object, and `k++` there makes a number of it first. In a later step, or the next round of a
// loop, a register with it is a variable of the interpreter.
const IN_MEMORY = 16;
const either = (a, b) => (a === YES || b === YES ? YES : a | b);
const join = (a, b) => of(either(inputOf(a), inputOf(b)), either(unprovenOf(a), unprovenOf(b)));

const MOST_INSIDE = 1000; // Objects in one another that are looked through
const MOST_SCOPES = 100; // Variables of the same place in their scopes that are compared one by one
const MOST_PASSED = 50; // Entries of a list that apply() passes on, as in src/shadow.js
const WHOLE = /^(i8|u8|i16|u16|i32|u32)$/; // Typed arrays that make a whole number of everything
// Built-in functions that keep nothing and change nothing that they are given.
const LEAVES =
  /^(imul|fromCharCode|fromCodePoint|charCodeAt|codePointAt|charAt|at|abs|ceil|floor|round|trunc|sign|sqrt|pow|min|max|log|clz32|String|Number|Boolean|parseInt|parseFloat|toString|valueOf|slice|substring|substr|indexOf|join|concat|keys|isArray|from|get|has|hasOwn|hasOwnProperty|split)$/;
const isObject = (v) => v instanceof Ref && v.what !== 'text';
const isText = (v) => typeof v === 'string' || (v instanceof Ref && v.what === 'text');
const isSame = (a, b) => Object.is(a, b) || (a instanceof Ref && b instanceof Ref && a.id === b.id);

export class InputWalk {
  /** Place in the code, such as `7:41` -> YES or PERHAPS: a counter there held what no rule proves to be a number. */
  counters = new Map();
  /** The same, where it held something of an input. */
  counted = new Map();
  /** Places that write something of an input into the program, or make or name an instruction with it. */
  choices = new Map();
  /** Places that make code of an input before the first instruction runs. The code of the VM itself can be made so. */
  prepared = new Map();
  /** Why nothing of this can be relied on, or null. */
  doubt = null;
  #marks = []; // Place of the links -> mark
  #sources = []; // The same -> where the value was read
  #globals = new Map(); // Variable of the page -> mark
  #slots = new Map(); // Number of a variable in its scope -> { all, places }, for those that are found by name
  #lookedUp = new Map(); // Name of a variable -> mark, where V8 looked for it by name
  #names = new Set(); // Names of properties that got something of an input: one can be a variable of the page
  #from = new Map(); // Number of an object -> whether what nobody was seen writing into it came in
  #mixed = new Set(); // Objects in which something of an input was put
  #holding = new Map(); // Number of an object -> the numbers of the objects in it
  #within = new Map(); // Number of a list -> the list that it was read out of
  #tables = new Set(); // Objects out of which the interpreter took a function by the number of an instruction
  #arguments = new Set(); // Objects that share their entries with the parameters of a function
  #unnamed = NUMBER; // What was written into variables without saying into which one
  #isSpread = false; // Whether something of an input is in any object or variable
  #hasBegun = false;
  #hasWith = false; // Then an object can stand in for a scope
  #step = 0;
  #about = new Map(); // Program -> what each of its bytecodes does
  #programs; // Numbers of the objects that are known to be programs, and texts
  #program; // The one that the instructions are read out of now

  /**
   * `picks`: from picksOf() of src/instruction-ways.js. `programs`: what the VM is known to read instructions out of,
   * the first one first. `code`: the number of the function with the dispatcher.
   */
  constructor(records, { picks, programs, code, ...options }) {
    this.#programs = programs;
    [this.#program] = programs;
    const codes = codesOf(records);
    const each = [...codes];
    joinCopies(codes, code);
    this.numbers = new Map(each.map(([number, one]) => [number, one.number]));
    const follows = {
      wrote: (place, f, n) => this.#wrote(place, f, n),
      gave: (place, kind, isUnseen, f) => (f.found = this.#found(place, kind, isUnseen, f)),
      took: (place, isKnown, f) => (f.taken = isKnown ? (this.#marks[place] ?? PLAIN) : UNKNOWN),
    };
    this.links = new Links(records, undefined, { follows, picks, ...options });
    this.#watch(this.links.check.eyes);
  }
  run() {
    const { check } = this.links.run();
    if (!check.isWhole) this.doubt ??= 'a part of the trace is missing';
    return this;
  }

  #watch(eyes) {
    const links = { ...eyes };
    eyes.runs = (offset, f) => this.#runs(offset, f);
    eyes.touch = (object, key, isWrite, f) => {
      if (isWrite && isObject(object)) this.#puts(object, key, f);
      links.touch(object, key, isWrite, f);
    };
    eyes.scope = (number, slot, isWrite, f) => {
      f.slot = slot;
      links.scope(number, slot, isWrite, f);
    };
    eyes.gave = (v, f, offset) => {
      f.found = undefined;
      links.gave(v, f, offset);
      this.#gave(v, f);
    };
    eyes.resized = (name, list, before, given, f, ...more) => {
      f.taken = UNKNOWN;
      links.resized(name, list, before, given, f, ...more);
      if (/^(pop|shift)$/.test(name)) f.mark = f.acc === undefined ? PLAIN : f.taken | IN_MEMORY;
    };
    eyes.enter = (f, caller) => {
      links.enter(f, caller);
      this.#enter(f, caller);
    };
    eyes.leave = (f) => {
      const isOver = /^(Return|SuspendGenerator)$/.test(f.op?.name);
      const { above } = f;
      if (!above) return;
      above.back = isOver ? { v: f.acc, mark: f.mark, source: f.source } : null;
      // A built-in function that called it can put this anywhere.
      if (isOver && above.op.kind === 'call') (above.passing.got ??= []).push(above.back);
    };
    eyes.resume = (f, before) => {
      links.resume(f, before);
      before.marks.forEach((mark, n) => (f.marks[n] = join(f.marks[n], mark)));
      f.isInVm ||= before.isInVm;
    };
    eyes.caught = (f) => Object.assign(f, { mark: SAID, source: undefined, late: null });
  }

  // ---- Registers and the accumulator
  #keeps(f, register, mark) {
    f.marks[register] = mark;
    if (mark & IN_MEMORY) f.readAt[register] = this.#step;
  }
  #markIn(f, register) {
    const mark = f.marks[register];
    return mark & IN_MEMORY && f.readAt[register] !== this.#step ? mark & ~IN_MEMORY : mark;
  }
  #opsOf(program) {
    if (!this.#about.has(program)) this.#about.set(program, []);
    return this.#about.get(program);
  }
  #runs(offset, f) {
    if (f.late) {
      f.mark = f.late(f.acc);
      f.source = undefined;
      f.late = null;
    }
    const op = (f.ops[offset] ??= { ...f.program.about(offset), offset, isHead: f.program.code.heads.has(offset) });
    const { kind, name, x, y } = op;
    const { marks, sources } = f;
    f.op = op;
    f.back = null;
    if (op.isHead) this.#step++;
    if (f.program.picks?.has(offset)) this.#picks(op, f);
    f.put = f.mark; // What a write that follows puts there
    switch (kind) {
      case 'load':
        f.mark = this.#markIn(f, x);
        f.source = sources[x];
        return;
      case 'store':
        this.#keeps(f, x, f.mark);
        sources[x] = f.source;
        return;
      case 'move':
        this.#keeps(f, y, this.#markIn(f, x));
        sources[y] = sources[x];
        return;
      case 'calculate':
        f.mark = join(marks[y], f.mark);
        if (name !== 'Add') f.mark = of(inputOf(f.mark), name.startsWith('Test') ? YES : NO);
        f.source = sources[y] ?? f.source;
        return;
      case 'with-number':
        if (name === 'Inc') this.#counts(op, f);
        else if (name !== 'AddSmi') f.mark = of(inputOf(f.mark), NO);
        return;
      case 'change':
        if (name === 'ToNumeric') this.#counts(op, f);
        else f.mark = of(inputOf(f.mark), /^(Negate|BitwiseNot|ToNumber)$/.test(name) ? NO : YES);
        return;
      case 'compare':
      case 'type':
        f.mark = of(inputOf(f.mark), YES);
        return;
      case 'number':
        f.mark = NUMBER;
        break;
      case 'constant':
        f.mark = typeof f.program.code.constants[x] === 'number' ? NUMBER : PLAIN;
        break;
      case 'fixed':
        if (name === 'StaGlobal') this.#storesGlobal(op, f);
        f.mark = PLAIN;
        break;
      case 'put':
        if (name !== 'DefineKeyedOwnPropertyInLiteral') f.mark = PLAIN;
        break;
      case 'get': {
        const isInRegister = y >= 0;
        const isInCode = !isInRegister && op.z >= 0;
        const key = isInRegister ? f.R[y] : isInCode ? f.program.code.constants[op.z] : f.acc;
        const by = isInRegister ? marks[y] : isInCode ? PLAIN : f.mark;
        f.getting = { object: f.R[x], mark: marks[x], key, by };
        return;
      }
      case 'call':
        this.#calls(op, f);
        return;
      case 'spoil':
        this.#spoils(op, f);
        return;
      case 'nothing':
        this.#others(op, f);
        return;
      default:
        return;
    }
    f.source = undefined;
  }
  #spoils(op, f) {
    const { name, registers } = op;
    const isOfCode = name === 'Mov' || name === 'PushContext';
    if (name === 'CreateWithContext') this.#hasWith = true;
    if (name === 'CallRuntime') this.#evals(op, f);
    if (op.waits) this.#waitsFor(op, f);
    for (const n of registers) {
      f.marks[n] = name === 'ToObject' ? f.mark : isOfCode ? PLAIN : SAID;
      f.sources[n] = undefined;
    }
  }
  // V8 says what comes out, and an object can have in it whatever the bytecode was given.
  #waitsFor({ offset, name }, f) {
    const { reads } = f.program.uses(offset);
    const isAlone = /^Create(?!ArrayFromIterable)/.test(name); // The accumulator is something else
    const given = [isAlone ? undefined : f.acc, ...reads.map((n) => f.R[n])];
    const marks = [isAlone ? PLAIN : f.mark, ...reads.map((n) => f.marks[n])];
    const all = marks.some((mark, n) => inputOf(mark) || this.#mayHold(given[n]));
    f.late = (v) => {
      if (v !== undefined && !isObject(v)) return SAID;
      if (isObject(v)) this.#madeOf(v, given, all ? PERHAPS : NO);
      return of(all ? PERHAPS : NO, YES);
    };
  }
  #madeOf(v, given, input) {
    if (input) this.#from.set(v.id, either(this.#from.get(v.id) ?? NO, input));
    for (const one of given) this.#holds(v, one, NO);
  }
  #others(op, f) {
    const { name, offset } = op;
    if (name === 'CallRuntime') this.#evals(op, f);
    if (name === 'CreateWithContext') this.#hasWith = true;
    const { code } = f.program;
    if (/^Test(In|InstanceOf|Undetectable)$/.test(name)) {
      const all = f.program.uses(offset).reads.reduce((sum, n) => join(sum, f.marks[n]), f.mark);
      f.mark = of(inputOf(all), YES);
    } else if (/^Lda(Lookup)?Global/.test(name)) {
      const variable = String(code.constants[code.at.get(offset).operands[0]]);
      const isShared = this.#names.has(variable) || (this.#hasWith && this.#isSpread);
      const mark = join(this.#globals.get(variable) ?? PLAIN, isShared ? UNKNOWN : NUMBER);
      f.late = () => mark;
      if (!isStandard(variable)) return;
      f.late = (v) => {
        f.isStandard = v;
        return mark;
      };
    } else if (name.startsWith('LdaLookup')) {
      const at = name.startsWith('LdaLookupContext') ? code.at.get(offset).operands[1] : undefined;
      const variable = String(code.constants[code.at.get(offset).operands[0]]);
      f.late = (v) => this.#byName(variable, at, v);
    } else if (name === 'StaLookupSlot') {
      const variable = String(code.constants[code.at.get(offset).operands[0]]);
      this.#lookedUp.set(variable, join(this.#lookedUp.get(variable) ?? f.mark, f.mark));
      if (inputOf(f.mark)) this.#isSpread = true;
      this.#unnamed = join(this.#unnamed, f.mark);
      this.#globals.set(variable, join(this.#globals.get(variable) ?? f.mark, f.mark));
    } else if (/^Create(Unmapped|Mapped)Arguments$|^CreateRestParameter$/.test(name)) {
      f.late = (v) => {
        if (isObject(v)) this.#from.set(v.id, inputOf(f.all));
        if (isObject(v) && name === 'CreateMappedArguments') this.#arguments.add(v.id);
        return of(inputOf(f.all), YES);
      };
    } else if (name.startsWith('Delete')) {
      const { mark } = f;
      f.late = () => of(inputOf(mark), YES);
    } else if (op.waits) this.#waitsFor(op, f);
  }
  // V8 looked for a variable and did not say in which scope it was. It is one that has this value now.
  #byName(name, slot, v) {
    if (this.#names.has(name) || (this.#hasWith && this.#isSpread)) return UNKNOWN;
    let mark = this.#lookedUp.get(name);
    const { all, places } = this.#slots.get(slot) ?? {};
    if (!places && mark === undefined) return this.#isSpread ? UNKNOWN : of(NO, PERHAPS);
    if (places?.size > MOST_SCOPES) return join(all, mark ?? all);
    for (const place of places ?? [])
      if (isSame(this.links.valueAt(place), v)) mark = join(mark ?? this.#marks[place], this.#marks[place]);
    return mark ?? (this.#isSpread ? UNKNOWN : of(NO, PERHAPS));
  }
  // Out of what the interpreter picks by it reads its program.
  #picks({ kind, x, y }, f) {
    const { sources } = f;
    const inRegister = { calculate: sources[y], get: y >= 0 ? sources[y] : undefined, call: sources[x] }[kind];
    const source = inRegister ?? f.source;
    f.isInVm = true;
    this.#hasBegun = true;
    this.#step++;
    if (source === undefined) {
      if (!f.hasPicked) this.doubt ??= 'the instructions come from somewhere that was not followed';
      return;
    }
    f.hasPicked = true;
    if (!this.#programs.has(source) && !this.#programs.has(this.#within.get(source)))
      this.doubt ??= 'the instructions come from another program than those that were read';
    this.#program = source;
  }
  #counts(op, f) {
    if (typeof f.acc !== 'number') {
      f.mark = of(inputOf(f.mark), NO); // It is made a number first
      return;
    }
    if (f.mark & IN_MEMORY) f.mark = of(inputOf(f.mark), NO);
    if (unprovenOf(f.mark) === NO) return;
    this.#notes(this.counters, op, f, unprovenOf(f.mark));
    this.#notes(this.counted, op, f, inputOf(f.mark));
  }
  #notes(all, { offset }, { program }, answer) {
    if (answer === NO) return;
    const { number } = program.code;
    const site = `${this.numbers.get(number) ?? number}:${offset}`;
    all.set(site, either(all.get(site) ?? NO, answer));
  }

  // ---- Objects
  #isProgram(object) {
    if (isText(object)) return isSame(object, this.#program);
    return isObject(object) && (object.id === this.#program || object.id === this.#within.get(this.#program));
  }
  // The instructions that ran before or will run can lie beside this one, if each is a list of its own.
  #isOfProgram(object) {
    if (this.#isProgram(object)) return true;
    const list = this.#within.get(object.id);
    return list !== undefined && (list === this.#program || list === this.#within.get(this.#program));
  }
  #found(place, kind, isUnseen, f) {
    if (kind === MAYBE) {
      // A variable changes by its own bytecodes, or by one that names no variable of a scope.
      if (f.op.kind === 'scope') return join(this.#marks[place] ?? PLAIN, this.#unnamed);
      return this.#isSpread ? UNKNOWN : of(NO, PERHAPS);
    }
    return isUnseen ? undefined : (this.#marks[place] ?? PLAIN);
  }
  #wrote(place, f, n) {
    const mark = (n === undefined ? f.put : n === null ? NUMBER : (f.passing?.marks[n] ?? UNKNOWN)) & ~IN_MEMORY;
    this.#marks[place] = mark;
    if (n === undefined && f.op.kind === 'scope') {
      const slot = this.#slots.get(f.slot) ?? { all: mark, places: new Set() };
      slot.all = join(slot.all, mark);
      if (slot.places.size <= MOST_SCOPES) slot.places.add(place);
      this.#slots.set(f.slot, slot);
    }
    this.#sources[place] = n === undefined ? f.source : undefined;
    if (inputOf(mark)) this.#isSpread = true;
    if (n > 0) this.#holds(f.passing.given[0], f.passing.given[n], mark);
  }
  // The accumulator is about to be written into an object.
  #puts(object, key, f) {
    const { op, acc, put, marks } = f;
    const by = op.y >= 0 ? marks[op.y] : PLAIN;
    const both = either(inputOf(put), inputOf(by));
    this.#holds(object, acc, both);
    if (this.#arguments.has(object.id)) this.#unnamed = join(this.#unnamed, of(both, unprovenOf(put)));
    if (both && object.what === 'object') this.#names.add(String(key));
    const isInstruction = isCode(acc) && this.#tables.has(object.id);
    if (this.#hasBegun && (isInstruction || this.#isOfProgram(object)))
      this.#notes(this.choices, op, f, both && !f.isInVm ? PERHAPS : both);
    if (object.what === 'typed' && WHOLE.test(object.about)) f.put = of(inputOf(put), NO);
    // Under a name that came in it can be the value of any place, and none of them says so.
    if (inputOf(by)) f.put = join(f.put, of(inputOf(by), NO));
  }
  #holds(object, v, input) {
    if (inputOf(input)) this.#mixed.add(object.id);
    if (!isObject(v) || v.id === object.id || v.what === 'native') return;
    if (!this.#holding.has(object.id)) this.#holding.set(object.id, new Set());
    this.#holding.get(object.id).add(v.id);
  }
  // Whether something of an input can be found in this object, or in one that it holds.
  #mayHold(v) {
    if (!isObject(v) || v.what === 'native' || !this.#isSpread) return NO;
    const seen = new Set([v.id]);
    for (const id of seen) {
      if (this.#from.get(id) || this.#mixed.has(id) || seen.size > MOST_INSIDE) return PERHAPS;
      for (const inner of this.#holding.get(id) ?? []) seen.add(inner);
    }
    return NO;
  }

  // ---- What V8 gave
  #gave(v, f) {
    const { op, back } = f;
    if (op.kind === 'nothing' || op.kind === 'spoil' || op.kind === 'fixed') return; // See `late`
    f.source = undefined;
    if (back && isSame(back.v, v) && !op.name.startsWith('Construct')) {
      f.mark = back.mark;
      f.source = back.source;
    } else if (op.kind === 'get') f.mark = this.#read(v, f, f.getting);
    else if (op.kind === 'call') f.mark = f.passing ? this.#called(v, f, f.passing) : GIVEN;
    // A variable. One that nobody was seen writing got its value with its scope, such as the error of a `catch`.
    else f.mark = f.found ?? (v === undefined || isCode(v) ? PLAIN : SAID);
  }
  #read(v, f, { object, key, mark, by }) {
    const isProgram = this.#isProgram(object);
    if (isObject(v) && isObject(object)) {
      this.#holds(object, v, NO);
      if (object.what === 'Array' && v.what === 'Array' && typeof key === 'number') this.#within.set(v.id, object.id);
      if (isCode(v) && f.program.picks?.has(f.op.offset)) this.#tables.add(object.id);
    }
    f.source = isText(object) ? object : object?.id;
    if (isProgram) return of(inputOf(by), typeof v === 'number' ? NO : YES) | IN_MEMORY;
    const isLength = key === 'length' && typeof v === 'number' && (isText(object) || object?.what === 'Array');
    if (!isObject(object)) return of(either(inputOf(mark), inputOf(by)), isLength ? NO : YES);
    // If nobody was seen writing it, it is what the object is.
    const found = f.found ?? of(either(inputOf(mark), this.#from.get(object.id) ?? NO), YES);
    const place = this.links.placeNow(object, key);
    if (!this.#programs.has(object.id)) f.source = this.#sources[place] ?? f.source;
    if (isObject(v) && inputOf(found)) this.#from.set(v.id, either(this.#from.get(v.id) ?? NO, inputOf(found)));
    return of(either(inputOf(found), inputOf(by)), isLength ? NO : unprovenOf(found)) | IN_MEMORY;
  }

  // ---- Calls
  #calls(op, f) {
    const { x, registers, name } = op;
    const { R } = f;
    const hasReceiver = op.z === 1;
    const callee = R[x];
    const given = registers.map((n) => R[n]);
    const those = registers.map((n) => this.#markIn(f, n));
    f.passing = { callee, given, marks: those, hasReceiver, name, registers };
    if (!(callee instanceof Ref) || callee.what === 'function') return;
    const inputs = given.map((v, n) => either(inputOf(those[n]), this.#mayHold(v)));
    const any = inputs.reduce(either, NO);
    if (!any) return;
    if ([callee, ...given].some(makesCode)) this.#makes(op, f, any);
    if (callee.what === 'native' && LEAVES.test(callee.about) && !given.some(isCode)) return;
    for (const [n, v] of given.entries()) {
      const others = inputs.filter((_, k) => k !== n).reduce(either, NO);
      if (!others || !isObject(v) || isCode(v)) continue;
      this.#mixed.add(v.id);
      if (this.#arguments.has(v.id)) this.#unnamed = UNKNOWN;
      this.#isSpread = true;
      if (this.#hasBegun && (this.#isOfProgram(v) || this.#tables.has(v.id))) this.#notes(this.choices, op, f, others);
    }
  }
  // For a direct eval V8 is asked for the function that its text becomes, with eval itself and the text.
  #evals(op, f) {
    const [callee, text] = f.program.uses(op.offset).reads;
    if (text !== undefined && makesCode(f.R[callee])) this.#makes(op, f, inputOf(f.marks[text]));
  }
  #makes(op, f, input) {
    this.#notes(this.#hasBegun ? this.choices : this.prepared, op, f, input);
  }
  #called(v, f, { callee, given, marks, hasReceiver, name, got = [] }) {
    const [first] = given;
    const returned = got.some((one) => inputOf(one.mark) || this.#mayHold(one.v)) ? PERHAPS : NO;
    const all = marks.reduce((sum, mark) => either(sum, inputOf(mark)), returned);
    const any = given.reduce((sum, one) => either(sum, this.#mayHold(one)), all);
    const { what, about } = callee instanceof Ref ? callee : {};
    if (isCode(v) && isObject(first) && f.program.picks?.has(f.op.offset)) this.#tables.add(first.id);
    if (name.startsWith('Construct')) {
      const input = what === 'native' || f.isInVm ? any : either(any, PERHAPS);
      if (isObject(v)) this.#madeOf(v, [...given, ...got.map((one) => one.v)], input);
      return of(input, YES);
    }
    if (what !== 'native') return of(either(any, this.#isSpread ? PERHAPS : NO), YES);
    if (about === 'push' && first?.what === 'Array') return of(inputOf(marks[0]), typeof v === 'number' ? NO : YES);
    if (hasReceiver && isText(first) && about === 'charCodeAt') {
      f.source = first;
      return of(this.#isProgram(first) ? inputOf(marks[1] ?? NUMBER) : any, NO);
    }
    if (isObject(v)) this.#madeOf(v, [...given, ...got.map((one) => one.v)], any);
    return of(isObject(v) || isOfLanguage(about) ? any : YES, YES);
  }
  // The marks of what a function was called with, `this` first, or null if nobody knows.
  #passed({ code }, caller) {
    const { passing, op } = caller;
    if (op?.kind !== 'call' || !passing) return null;
    const { callee, given, marks, hasReceiver, name } = passing;
    const is = (v) => v instanceof Ref && v.what === 'function' && v.about === `${code.script}:${code.start}`;
    if (is(callee) && !name.endsWith('Spread')) return hasReceiver ? marks : [PLAIN, ...marks];
    if (callee?.what !== 'native' || !hasReceiver) return null;
    if (callee.about === 'call' && is(given[0])) return marks.slice(1);
    if (callee.about !== 'apply') return null;
    const at = [0, 1].find((n) => is(given[n]));
    if (at === undefined) return null;
    const list = given[at + 2];
    const entries = Array.from({ length: isObject(list) ? MOST_PASSED : 0 }, (_, n) => {
      const place = this.links.placeNow(list, n);
      if (!this.links.isCertain(place, list)) return place === undefined && !this.#mayHold(list) ? PLAIN : UNKNOWN;
      return this.#marks[place] ?? of(this.#from.get(list.id) ?? NO, YES);
    });
    return [marks[at + 1] ?? PLAIN, ...entries];
  }
  #enter(f, caller) {
    const { program, R } = f;
    const passed = caller ? this.#passed(program, caller) : null;
    f.above = caller;
    f.ops = this.#opsOf(program);
    f.isInVm = !!caller?.isInVm;
    f.mark = PLAIN;
    f.sources = [];
    f.readAt = [];
    f.marks = new Array(program.size).fill(PLAIN);
    f.all = passed ? passed.slice(1).reduce(join, NUMBER) : GIVEN;
    const parameters = program.names.flatMap((name, register) => {
      if (name === '<this>') return [[0, register]];
      return /^a\d+$/.test(name) ? [[Number(name.slice(1)) + 1, register]] : [];
    });
    for (const [n, register] of parameters) {
      const v = R[register];
      if (passed) this.#keeps(f, register, passed[n] ?? PLAIN);
      // The browser called it, or a built-in function.
      else if (v !== undefined && !isObject(v)) f.marks[register] = caller ? SAID : GIVEN;
      else f.marks[register] = of(v !== undefined && n && (!caller || this.#isSpread) ? PERHAPS : NO, YES);
    }
    const isGiven = !f.isInVm && !caller?.isInside;
    const those = passed ? caller.passing.given : [];
    const hasArguments = those.some((v, n) => (n || !caller.passing.hasReceiver) && !isSame(v, caller.isStandard));
    f.isInside = !!caller?.isInside || hasArguments;
    if (f.isInVm || !passed) return;
    // The VM did not run yet: nothing says what else there could be.
    const mark = of(isGiven ? YES : NO, YES);
    for (const [n, register] of parameters) {
      if (!n) continue;
      f.marks[register] = join(f.marks[register], mark);
      this.#comes(R[register], mark);
    }
    if (isGiven && hasArguments) f.all = GIVEN;
    // It is the same value in the caller.
    for (const n of caller.passing.registers) caller.marks[n] = join(caller.marks[n], mark);
  }
  // An object came in, with all that is in it.
  #comes(v, mark, seen = new Set()) {
    if (!isObject(v) || isCode(v) || seen.has(v.id)) return;
    seen.add(v.id);
    if (inputOf(mark)) {
      this.#from.set(v.id, YES);
      this.#isSpread = true;
    }
    for (const place of this.links.placesIn(v)) this.#marks[place] = join(this.#marks[place] ?? PLAIN, mark);
    for (const id of this.#holding.get(v.id) ?? []) this.#comes(new Ref(id, 'object', ''), mark, seen);
  }
  #storesGlobal({ offset }, f) {
    const { code } = f.program;
    this.#globals.set(String(code.constants[code.at.get(offset).operands[0]]), f.mark);
    if (inputOf(f.mark)) this.#isSpread = true;
  }
}
