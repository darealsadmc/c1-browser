// Turns the instructions of one WebAssembly function into statements and folded expressions.
//
// The stack disappears: what an instruction leaves there becomes part of the instruction that takes it. An expression
// that
// waits on the stack is only written where it is used if nothing in between can change what it gives, or could be
// seen
// to happen in another order: memory, variables, calls and traps. Otherwise it gets a variable of its own at the
// place
// where it was calculated. So the statements do the same as the bytes, in the same order.
//
// An expression: { op, args, type, at, ...what follows the instruction }, and for the order of things
//   reads    variables; a global is GLOBAL + its number     looks    it reads memory or a table
//   traps    it can stop the program                        effect   a call or a change of memory
//   size     how many instructions it is made of
// A statement: { do, at: [positions of its own instructions], ... }
//   set { to, value }   global { index, value }   store { op, args, offset }   run { value }   return { values }
//   several { to: [variables], value }   trap   leave { label }   again { label }   if { test, yes, no }
//   block { label, body }   loop { label, body }   switch { value, cases: [{ values, body }], other }
import { readBody } from './wasm-body.js';
import { isSpecial } from './wasm-module.js';
import { LETTERS, opOf } from './wasm-opcodes.js';

export const GLOBAL = 1e6; // More than a function can have variables
const LARGEST = 24; // Instructions in one expression. More is hard to read

// Instructions for objects of the engine, exceptions and memory of 64 bits are read, but have no form here yet.
export class Unreadable extends Error {}
const refuse = (what, i) => {
  throw new Unreadable(`${what} at byte 0x${i.at.toString(16)}`);
};

export const isPlain = (e) => /const$|^(local\.get|ref\.null|ref\.func)$/.test(e.op);
const isConstant = (e) => isPlain(e) && e.op !== 'local.get';
const union = (lists) => [...new Set(lists.flat())];

// Division by a known number other than 0 and -1 always works.
function canTrap({ op }, args) {
  if (/\.(div|rem)_[su]$/.test(op) && !/x\d/.test(op)) {
    const [, by] = args;
    const isKnown = by.op.endsWith('.const') && by.value !== 0 && by.value !== 0n;
    return !isKnown || (op.endsWith('div_s') && BigInt(by.value) === -1n);
  }
  return /\.trunc_f|^table\.get$|^ref\.as_non_null$/.test(op);
}

export function expression(i, args, type, more = {}) {
  const isLoad = /\.load/.test(i.op);
  const isAtomic = /atomic/.test(i.op);
  const isCall = /^call/.test(i.op);
  return {
    ...i,
    args,
    type,
    reads: union([...args.map((a) => a.reads), more.reads ?? []]),
    looks: isLoad || isCall || /^(memory|table)\./.test(i.op) || args.some((a) => a.looks),
    traps: isLoad || isCall || canTrap(i, args) || args.some((a) => a.traps),
    effect: isCall || isAtomic || /\.grow$/.test(i.op) || args.some((a) => a.effect),
    size: args.reduce((n, a) => n + a.size, 1),
  };
}
export const read = (variable, type, at) =>
  expression({ op: 'local.get', index: variable, at, end: at }, [], type, { reads: [variable] });

const NOTHING = { reads: [], looks: false, traps: false, effect: false };
// Whether `earlier`, which waits, has to be calculated before `next` happens. `next.writes`: variables it changes.
function hasToComeFirst(earlier, next) {
  if (next.writes.some((v) => earlier.reads.includes(v))) return true;
  const seesGlobals = earlier.reads.some((v) => v >= GLOBAL);
  if (next.effect && (earlier.looks || seesGlobals || earlier.traps || earlier.effect)) return true;
  if (next.leaves && (earlier.traps || earlier.effect)) return true;
  if (!earlier.effect) return earlier.traps && next.writes.some((v) => v >= GLOBAL);
  return next.traps || next.looks || [...next.reads, ...next.writes].some((v) => v >= GLOBAL);
}

class Lifter {
  constructor(m, f) {
    Object.assign(this, { m, f });
    this.types = [...f.params, ...f.locals];
    this.own = this.types.length;
    this.stack = [];
    this.out = [];
    this.frames = [];
    this.labels = 0;
    this.dead = false;
    this.skipped = []; // Positions of instructions that can never run
    this.framing = []; // Positions of `end`, `else`, `nop` and others that only hold the rest together
  }
  variable(type) {
    this.types.push(type);
    return this.types.length - 1;
  }
  push(e) {
    this.stack.push(e);
    if (e.size > LARGEST) this.keep(this.stack.length - 1);
  }
  pop() {
    return this.stack.pop() ?? refuse('An empty stack', this.now);
  }
  popMany(count) {
    if (!count) return [];
    if (count > this.stack.length) refuse('An empty stack', this.now);
    return this.stack.splice(-count);
  }
  // Puts everything on the stack into variables that `next` would change or overtake, the lowest first.
  settle(next, below = this.stack.length) {
    const chosen = [];
    const later = [next];
    for (let n = below - 1; n >= 0; n--) {
      const e = this.stack[n];
      if (!later.some((x) => hasToComeFirst(e, x))) continue;
      chosen.unshift(n);
      later.push({ ...e, writes: [] });
    }
    for (const n of chosen) this.#store(n);
  }
  #store(n) {
    const e = this.stack[n];
    const to = this.variable(e.type);
    this.out.push({ do: 'set', to, value: e, at: [] });
    this.stack[n] = read(to, e.type, e.at);
  }
  // Gives one entry of the stack a variable of its own.
  keep(n) {
    this.settle({ ...this.stack[n], writes: [] }, n);
    this.#store(n);
  }
  // What waits while a block runs has to be calculated in front of it, once for all ways through the block. A
  // variable is
  // as good, if the block does not change it. Those that were made here only change where nobody waits for the old
  // value.
  keepFor(i) {
    const canStay = (e) => isConstant(e) || (e.op === 'local.get' && (e.index >= this.own || !i.writes?.has(e.index)));
    for (let n = 0; n < this.stack.length; n++) if (!canStay(this.stack[n])) this.keep(n);
  }
  emit(statement, about) {
    this.settle({ ...NOTHING, writes: [], ...about });
    this.out.push(statement);
  }
  set(to, value, at) {
    this.emit({ do: 'set', to, value, at }, { ...value, writes: [to] });
  }

  // ---- Blocks

  open(i, kind) {
    const { params, results } = i;
    this.keepFor(i);
    const given = this.popMany(params.length);
    const frame = {
      kind,
      label: ++this.labels,
      params,
      results,
      given,
      outer: this.out,
      height: this.stack.length,
      at: [i.at],
      used: false,
    };
    frame.to = kind === 'loop' ? params.map((t) => this.variable(t)) : results.map((t) => this.variable(t));
    frame.after = kind === 'loop' ? results.map((t) => this.variable(t)) : frame.to;
    if (kind === 'loop') {
      this.stack.push(...given);
      this.assign(frame.to, []);
      this.popMany(given.length);
      this.stack.push(...frame.to.map((v, n) => read(v, params[n], i.at)));
    } else this.stack.push(...given);
    this.frames.push(frame);
    this.out = [];
    return frame;
  }
  // The uppermost values of the stack into variables. They stay on the stack.
  assign(to, at) {
    if (!to.length) return;
    const first = this.stack.length - to.length;
    if (first < 0) refuse('An empty stack', this.now);
    // Two values can change places, and then none may be overwritten before it was read.
    if (to.length > 1 || this.stack.slice(first).some((e) => !isPlain(e))) {
      for (let n = first; n < this.stack.length; n++) {
        const e = this.stack[n];
        if (!isPlain(e) || to.some((v) => e.reads.includes(v))) this.keep(n);
      }
    }
    for (const [n, v] of to.entries()) this.set(v, this.stack[first + n], n ? [] : at);
  }
  finishArm(frame) {
    if (!this.dead) this.assign(frame.after, []);
    frame.reached ||= !this.dead;
    this.stack.length = frame.height;
    const body = this.out;
    this.dead = false;
    return body;
  }
  otherwise(i) {
    const frame = this.frames.at(-1);
    frame.yes = this.finishArm(frame);
    this.framing.push(i.at);
    this.stack.push(...frame.given);
    this.out = [];
  }
  close(i) {
    const frame = this.frames.pop();
    this.framing.push(i.at);
    if (frame.kind === 'if' && !frame.yes) {
      // Without an `else` what went in comes out.
      frame.yes = this.finishArm(frame);
      this.stack.push(...frame.given);
      this.out = [];
    }
    const body = this.finishArm(frame);
    const { label, at } = frame;
    this.out = frame.outer;
    if (frame.kind === 'if') {
      const test = { do: 'if', test: frame.test, yes: frame.yes, no: body, at };
      this.out.push(frame.used ? { do: 'block', label, body: [test], at: [] } : test);
    } else this.out.push({ do: frame.kind, label, body, at });
    this.stack.push(...frame.results.map((t, n) => read(frame.after[n], t, i.at)));
    // Nobody comes out of a block that ends with a jump and that nothing leaves.
    if (!frame.reached && !(frame.used && frame.kind !== 'loop')) this.dead = true;
  }
  target(depth) {
    return this.frames[this.frames.length - 1 - depth] ?? refuse('A label that is not there', this.now);
  }
  go(frame, at) {
    frame.used = true;
    return { do: frame.kind === 'loop' ? 'again' : 'leave', label: frame.label, at };
  }
  // One of several ways to go on: the statements that go to a label with the values it wants. The stack stays as it
  // is.
  way(depth) {
    if (depth === this.frames.length) return this.leaving([]);
    const frame = this.target(depth);
    const outer = this.out;
    const before = [...this.stack];
    this.out = [];
    this.assign(frame.to, []);
    const made = [...this.out, this.go(frame, [])];
    this.stack = before;
    this.out = outer;
    return made;
  }
  leaving(at) {
    const count = this.f.results.length;
    const values = count ? this.stack.slice(-count) : [];
    if (values.length < count) refuse('An empty stack', this.now);
    return [{ do: 'return', values, at }];
  }
  wants(depth) {
    return depth === this.frames.length ? this.f.results.length : this.target(depth).to.length;
  }
  // The value that decides where to go. What the ways take along is needed on more than one of them, so each of these
  // values has to be a variable or a constant.
  decision(count) {
    const last = this.stack.length - 1;
    for (let n = last - count; n < last; n++) if (n >= 0 && !isPlain(this.stack[n])) this.keep(n);
    const value = this.pop();
    this.settle({ ...value, writes: [], leaves: true });
    return value;
  }

  // ---- Instructions

  take(i) {
    this.now = i;
    const special = Lifter.special[i.op];
    if (special) return special.call(this, i);
    if (/^(struct|array|i31|any|extern)\.|^ref\.(eq|test|cast|i31|as)|^br_on|call_ref$/.test(i.op))
      refuse('Objects of the engine', i);
    if (/^(try|catch|throw|rethrow|delegate)/.test(i.op)) refuse('Exceptions', i);
    const { takes, gives } = opOf(i.code);
    const args = this.popMany(takes.length);
    if (gives) return this.push(expression(i, args, LETTERS[gives]));
    return this.emit({ do: 'store', ...i, args, at: [i.at] }, { ...expression(i, args), effect: true });
  }
  call(i, type, more) {
    const args = this.popMany(type.params.length + more);
    const { results } = type;
    const e = expression({ ...i, signature: type }, args, results[0]);
    if (results.length === 1) return this.push(e);
    if (!results.length) return this.emit({ do: 'run', value: e, at: [] }, e);
    const to = results.map((t) => this.variable(t));
    this.emit({ do: 'several', to, value: e, at: [] }, e);
    return this.stack.push(...to.map((v, n) => read(v, results[n], i.at)));
  }
  typeOf(i) {
    const type = this.m.types[i.type];
    if (type?.kind !== 'function') refuse('A call without a type of a function', i);
    return isSpecial(type) ? refuse('A call with a type that refers to others', i) : type;
  }
  finish(at) {
    this.settle({ ...NOTHING, writes: [], leaves: true }, this.stack.length - this.f.results.length);
    this.out.push(...this.leaving(at));
    this.dead = true;
  }

  static special = {
    nop(i) {
      this.framing.push(i.at);
    },
    block(i) {
      this.open(i, 'block');
    },
    loop(i) {
      this.open(i, 'loop');
    },
    if(i) {
      // The question is asked after everything that waits below it, and open() writes all of that down.
      const test = this.pop();
      this.open(i, 'if').test = test;
    },
    else(i) {
      this.otherwise(i);
    },
    end(i) {
      if (this.frames.length) this.close(i);
      else this.finish([i.at]);
    },
    br(i) {
      const { depth } = i;
      if (depth === this.frames.length) return this.finish([i.at]);
      const frame = this.target(depth);
      this.settle({ ...NOTHING, writes: [], leaves: true }, this.stack.length - frame.to.length);
      this.assign(frame.to, []);
      this.out.push(this.go(frame, [i.at]));
      this.dead = true;
    },
    br_if(i) {
      const test = this.decision(this.wants(i.depth));
      this.out.push({ do: 'if', test, yes: this.way(i.depth), no: [], at: [i.at] });
    },
    br_table(i) {
      const value = this.decision(this.wants(i.other));
      const numbers = Map.groupBy(i.depths.keys(), (n) => i.depths[n]);
      numbers.delete(i.other);
      const cases = [...numbers].map(([depth, values]) => ({ values, body: this.way(depth) }));
      this.out.push({ do: 'switch', value, cases, other: this.way(i.other), at: [i.at] });
      this.dead = true;
    },
    return(i) {
      this.finish([i.at]);
    },
    unreachable(i) {
      this.emit({ do: 'trap', at: [i.at] }, { leaves: true });
      this.dead = true;
    },
    drop(i) {
      const e = this.pop();
      if (e.effect || e.traps) this.emit({ do: 'run', value: e, at: [i.at] }, e);
      else this.framing.push(i.at, ...positions(e));
    },
    select(i) {
      const [a, b, test] = this.popMany(3);
      this.push(expression(i, [a, b, test], a.type));
    },
    'local.get'(i) {
      this.push({ ...read(i.index, this.types[i.index], i.at), end: i.end });
    },
    'local.set'(i) {
      this.set(i.index, this.pop(), [i.at]);
    },
    'local.tee'(i) {
      this.set(i.index, this.pop(), [i.at]);
      this.push(read(i.index, this.types[i.index], i.at));
    },
    'global.get'(i) {
      const g = this.m.globals[i.index];
      this.push(expression(i, [], g.type, { reads: g.changes ? [GLOBAL + i.index] : [] }));
    },
    'global.set'(i) {
      const value = this.pop();
      const about = { ...value, writes: [GLOBAL + i.index] };
      this.emit({ do: 'global', index: i.index, value, at: [i.at] }, about);
    },
    call(i) {
      this.call(i, this.m.functions[i.index], 0);
    },
    call_indirect(i) {
      this.call(i, this.typeOf(i), 1);
    },
    return_call(i) {
      this.call({ ...i, op: 'call' }, this.m.functions[i.index], 0);
      this.finish([]);
    },
    return_call_indirect(i) {
      this.call({ ...i, op: 'call_indirect' }, this.typeOf(i), 1);
      this.finish([]);
    },
    'ref.null'(i) {
      this.push(expression(i, [], `${i.heap}ref`));
    },
    'ref.func'(i) {
      this.push(expression(i, [], 'funcref'));
    },
    'ref.is_null'(i) {
      this.push(expression(i, [this.pop()], 'i32'));
    },
    'table.get'(i) {
      this.push(expression(i, [this.pop()], this.m.tables[i.table].type));
    },
    'table.set'(i) {
      const args = this.popMany(2);
      this.emit({ do: 'store', ...i, args, at: [i.at] }, { ...expression(i, args), traps: true, effect: true });
    },
    'table.grow'(i) {
      this.push(expression(i, this.popMany(2), 'i32'));
    },
    'table.fill'(i) {
      const args = this.popMany(3);
      this.emit({ do: 'store', ...i, args, at: [i.at] }, { ...expression(i, args), effect: true });
    },
    'memory.size'(i) {
      this.push(expression(i, [], 'i32'));
    },
    'memory.grow'(i) {
      this.push(expression(i, [this.pop()], 'i32'));
    },
  };
}

// All positions of instructions in an expression. What was only put in here has none (`at` is null), and an
// expression
// that was moved brings those of the statement it came from (`extra`).
export const positions = (e) => [...(e.at === null ? [] : [e.at]), ...(e.extra ?? []), ...e.args.flatMap(positions)];

const OPENS = new Set(['block', 'loop', 'if', 'try', 'try_table']);

// Gives each block the variables that are written in it, as `writes`.
function markWrites(instructions) {
  const open = [];
  for (const i of instructions) {
    if (OPENS.has(i.op)) {
      i.writes = new Set();
      open.push(i.writes);
    } else if (i.op === 'end' || i.op === 'delegate') {
      const inner = open.pop();
      for (const v of inner ?? []) open.at(-1)?.add(v);
    } else if (/^local\.(set|tee)$/.test(i.op)) open.at(-1)?.add(i.index);
  }
}
const refuseWide = (m, i) => {
  const usesMemory = i.offset !== undefined || /^memory\./.test(i.op);
  const memories = usesMemory ? [i.memory ?? 0, i.memory2] : [];
  const tables = [i.table, i.table2];
  if (memories.some((n) => m.memories[n]?.isWide) || tables.some((n) => m.tables[n]?.isWide))
    refuse('Addresses of 64 bits', i);
};
// { body, types: of every variable, given: how many of them are parameters, own: how many the function declares
// itself,
//   skipped, framing: positions that are in no statement }
export function liftFunction(m, f, instructions = readBody(m, f)) {
  markWrites(instructions);
  const lifter = new Lifter(m, f);
  let inside = 0; // How many blocks deep we are in code that can never run
  for (const i of instructions) {
    if (lifter.dead) {
      const isEnd = i.op === 'end' || i.op === 'delegate';
      const goesOn = inside === 0 && (isEnd || i.op === 'else');
      if (OPENS.has(i.op)) inside++;
      else if (isEnd && inside) inside--;
      if (!goesOn) {
        lifter.skipped.push(i.at);
        continue;
      }
      if (!lifter.frames.length) {
        lifter.framing.push(i.at);
        break;
      }
    }
    refuseWide(m, i);
    lifter.take(i);
  }
  const { out: body, types, skipped, framing } = lifter;
  return { body, types, given: f.params.length, own: f.params.length + f.locals.length, skipped, framing };
}
