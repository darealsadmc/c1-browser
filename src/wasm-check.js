// Compares the readable form of a module with the engine: every function is called with the same inputs, on the same
// memory and with the same answers from outside, and has to give the same results, traps, calls and memory.
import { answering, hash32 } from './wasm-imports.js';
import { instantiateReadable } from './wasm-instance.js';
import { ReadableModule } from './wasm-readable.js';
import { exportName, FUEL, limited, openModule } from './wasm-rewrite.js';

const PAGES = 256; // How much a memory may have here, 16 MB, if it does not begin with more
const SCRAMBLED = 16384;
const ARMS = 50; // The engine counts loops and calls, the readable form every way through an `if` as well
class TooLong extends Error {}

const SMALL = [0, 1, 2, 3, 4, 8, 16, 33, 64, 100, 1024, 2048, 4096, 5000, 16384, 40000];
const WORDS = [0, 1, -1, 2, 7, 16, 100, 1024, 4096, 65535, 0x7fffffff, -0x80000000];
const POINTED = [0, 1, -1, 0.5, 1e10, -0, NaN, Infinity, 3.7];
// Inputs from a number, so that a run can be done again. Small ones can be places in memory, wild ones are the
// corners.
export function inputFor(type, seed, isWild = true) {
  const n = hash32(seed);
  if (!isWild && type[0] === 'i') return type === 'i32' ? SMALL[n % SMALL.length] : BigInt(SMALL[n % SMALL.length]);
  if (type === 'i32') return n % 3 ? WORDS[(n >>> 8) % WORDS.length] : n % 2 ? (n >>> 8) % 60000 : n | 0;
  if (type === 'i64')
    return n % 3 ? BigInt(WORDS[(n >>> 8) % WORDS.length]) : BigInt.asIntN(64, BigInt(n) * 0x9e3779b97f4a7c15n);
  if (type === 'f32') return Math.fround(POINTED[n % POINTED.length]);
  return type === 'f64' ? POINTED[n % POINTED.length] : null;
}

const same = (a, b) =>
  Array.isArray(a)
    ? a.length === b?.length && a.every((x, n) => same(x, b[n]))
    : Object.is(a, b) || (typeof a === 'function' && typeof b === 'function');

// Places where two memories differ, without those that hold a NaN on both sides: its bits are not kept.
function differences(a, b) {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  if (x.equals(y)) return { real: [], nan: 0 };
  const real = [];
  let nan = 0;
  const [v, w] = [new DataView(a), new DataView(b)];
  // Whether some number with a point that has this byte in it is a NaN on both sides, wherever it begins.
  const isNaNAt = (n) => {
    for (const [size, read] of [
      [4, 'getFloat32'],
      [8, 'getFloat64'],
    ])
      for (let at = Math.max(0, n - size + 1); at <= n && at + size <= a.byteLength; at++)
        if (Number.isNaN(v[read](at, true)) && Number.isNaN(w[read](at, true))) return true;
    return false;
  };
  for (let n = 0; n < Math.min(x.length, y.length) && real.length < 4; n++) {
    if (x[n] === y[n]) continue;
    if (isNaNAt(n)) nan++;
    else real.push(n);
  }
  if (x.length !== y.length) real.push(Math.min(x.length, y.length));
  return { real, nan };
}

// Both forms of one module, with the same things around them.
class Pair {
  constructor(m, { pages, fuel, readable, compiled, arms }) {
    Object.assign(this, { m, fuel, readable });
    const small = { ...m, start: null, memories: m.memories.map((x) => limited(x, pages)) };
    this.outer = [answering(small), answering(small)];
    const [first, second] = this.outer;
    this.engine = new WebAssembly.Instance(compiled, first.imports).exports;
    this.fuelLeft = 0;
    const tick = (arm) => {
      arms.add(arm);
      if (--this.fuelLeft < 0) throw new TooLong();
    };
    this.own = instantiateReadable(small, second.imports, { tick, readable });
  }
  runEngine(index, args) {
    this.engine[FUEL].value = this.fuel;
    return this.#run(
      this.outer[0],
      () => this.engine[exportName('function', index)](...args),
      () => this.engine[FUEL].value === 0,
    );
  }
  runOwn(index, args) {
    this.fuelLeft = this.fuel * ARMS;
    return this.#run(
      this.outer[1],
      () => this.own.call(index)(...args),
      () => false,
    );
  }
  #run(outer, call, isEmpty) {
    outer.calls.length = 0;
    outer.seed = 1;
    try {
      const value = call();
      return { value };
    } catch (e) {
      if (e instanceof TooLong || isEmpty()) return { isTooLong: true };
      if (e instanceof RangeError) return { isTooDeep: true };
      // A vector on its way to an import, which JavaScript cannot take.
      if (e instanceof TypeError && outer === this.outer[0]) return { isTooLong: true };
      if (e instanceof WebAssembly.RuntimeError || e.isOurs) return { trap: e.message };
      throw e;
    }
  }
  memories() {
    return this.m.memories.map((x) => [
      this.engine[exportName('memory', x.index)].buffer,
      this.own.memories[x.index].buffer,
    ]);
  }
  // Other contents for the beginning of each memory, the same in both: a program does more when what it finds there
  // is not
  // all 0. Every second word can be a place in memory.
  scramble(seed) {
    for (const pair of this.memories()) {
      const words = pair.map((buffer) => new Int32Array(buffer, 0, Math.min(buffer.byteLength, SCRAMBLED) / 4));
      for (let n = 0; n < words[0].length; n++) {
        const value = inputFor('i32', seed * 100_003 + n, n % 4 === 3);
        for (const side of words) side[n] = value;
      }
    }
  }
  globals() {
    return this.m.globals
      .filter((g) => g.type !== 'v128')
      .map((g) => [g.index, this.engine[exportName('global', g.index)].value, this.own.globals[g.index].value]);
  }
}
const textOfValue = (x) =>
  typeof x === 'bigint'
    ? `${x}n`
    : Array.isArray(x)
      ? `[${x.map(textOfValue).join(', ')}]`
      : Object.is(x, -0)
        ? '-0'
        : typeof x === 'function'
          ? 'a function'
          : String(x);
const outcome = (r) =>
  r.trap
    ? `stops: ${r.trap}`
    : r.isTooLong
      ? 'does not end'
      : r.isTooDeep
        ? 'calls itself too deep'
        : textOfValue(r.value);

// { functions: { same, wrong, notRun, notReadable }, runs, stopped: runs that end in a trap, wrong: [{ index, args,
// why }], ways: { reached: Set, of: Map function -> { from, to } }: numbers of the bodies of functions and loops and of
// the sides of questions that the runs came to, and those that each function has. They stay the same for one module }
// `readable`: another form to compare, by default the one that ReadableModule writes.
export function checkReadable(m, options = {}) {
  const { only, inputs = 4, fuel = 20_000, pages = PAGES, onFunction } = options;
  const { readable = new ReadableModule(m, { counted: true }) } = options;
  const compiled = new WebAssembly.Module(openModule(m, { pages }));
  const arms = new Set();
  const about = { pages, fuel, readable, compiled, arms };
  let pair = new Pair(m, about);
  const { refused } = readable;
  const counts = { same: 0, wrong: 0, notRun: 0, notReadable: 0 };
  const out = { functions: counts, runs: 0, stopped: 0, cutOff: 0, nanBytes: 0, wrong: [], notRun: [], refused };
  const list = only ? m.functions.filter((f) => only.has(f.index)) : m.functions;
  for (const f of list) {
    if (f.import) continue;
    onFunction?.(f);
    if (refused.has(f.index)) {
      counts.notReadable++;
      continue;
    }
    // Vectors cannot come from JavaScript.
    if ([...f.params, ...f.results].includes('v128')) {
      counts.notRun++;
      out.notRun.push({ index: f.index, why: 'it takes or gives a vector' });
      continue;
    }
    let compared = 0;
    let why = null;
    for (let n = 0; n < inputs && !why; n++) {
      const args = f.params.map((t, i) => inputFor(t, f.index * 1000 + n * 50 + i, n % 4 === 2));
      if (n % 2) pair.scramble(f.index + n);
      const theirs = pair.runEngine(f.index, args);
      const isCut = theirs.isTooLong || theirs.isTooDeep;
      const ours = isCut ? null : pair.runOwn(f.index, args);
      if (isCut || ours.isTooDeep) {
        out.cutOff++;
        pair = new Pair(m, about);
        continue;
      }
      out.runs++;
      if (theirs.trap) out.stopped++;
      why = difference(pair, theirs, ours, out);
      if (why?.unreadable) {
        out.cutOff++;
        why = null;
        pair = new Pair(m, about);
        continue;
      }
      if (why) {
        out.wrong.push({ index: f.index, args: args.map(textOfValue), why });
        pair = new Pair(m, about);
      } else compared++;
    }
    if (why) counts.wrong++;
    else if (compared) counts.same++;
    else {
      counts.notRun++;
      out.notRun.push({ index: f.index, why: 'every call was cut off' });
    }
  }
  out.ways = { reached: arms, of: readable.printer.armsOf };
  return out;
}
function difference(pair, theirs, ours, out) {
  if (ours.trap?.startsWith('not readable')) return { unreadable: true };
  // Two traps in one expression can come in the other order, so their messages are not compared.
  if (!!theirs.trap !== !!ours.trap || ours.isTooLong || !same(theirs.value, ours.value))
    return `the module: ${outcome(theirs)}, readable: ${outcome(ours)}`;
  const [a, b] = pair.outer.map((o) => o.calls);
  const n = a.findIndex((call, i) => !same(call, b[i]));
  if (n >= 0 || a.length !== b.length)
    return `call ${n < 0 ? a.length : n} to the outside: ${textOfValue(a[n] ?? [])}, readable: ${textOfValue(b[n] ?? [])}`;
  for (const [index, x, y] of pair.globals())
    if (!same(x, y)) return `global ${index}: ${textOfValue(x)}, readable: ${textOfValue(y)}`;
  for (const [index, [x, y]] of pair.memories().entries()) {
    const { real, nan } = differences(x, y);
    out.nanBytes += nan;
    if (real.length) return `memory ${index} differs from byte ${real[0]} on`;
    if (nan) new Uint8Array(y).set(new Uint8Array(x));
  }
  return null;
}
