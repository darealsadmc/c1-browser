// Operands that the program writes itself while it runs: `C[a] = r[2] + 3`, where C[a] is an operand of the instruction
// behind it. Such a number is another one in each round, so it is no part of the instruction. It stays what it is in
// the script, a read of the list.
//
// Only where it is used as a value and nothing else. One that picks a register, a way or an address makes another
// instruction of it, and each of those is a version of its own, see src/instructions.js.
import { change, evaluate, num } from './formula.js';
import { Ref } from './shadow.js';

const NOT_PLAIN = new Set(['var', 'cell', 'at', 'next', 'to', 'here']);

export class WrittenOperands {
  #changing = new Set(); // Addresses that the program writes, and that held several numbers when they were read
  #holder = null; // The formula of the list with the program
  #others = new Map(); // Kind of an instruction -> the operands that are more than a value there, by their distance
  #blocksOf;

  /** `starts`: the runs that are asked for, see beginningOf(). `blocksOf`: kind -> Map place -> ways. */
  constructor(lifted, blocksOf, starts) {
    this.#blocksOf = blocksOf;
    const runs = new Set(starts.map(({ run }) => run.index));
    const [written, read] = [new Set(), new Map()];
    for (const { run, stretches } of lifted.steps) {
      if (!runs.has(run)) continue;
      const own = `${lifted.runs[run].program}.`;
      const addressOf = (place) => (place?.startsWith(own) ? Number(place.slice(own.length)) : NaN);
      // What an instruction reads where it writes is no operand: `C[i] ^= key` decrypts the program, once.
      const writes = new Set();
      for (const { effects } of stretches)
        for (const { place } of effects) if (Number.isInteger(addressOf(place))) writes.add(place);
      for (const place of writes) written.add(addressOf(place));
      for (const { reads } of stretches)
        for (const [place, v] of reads) {
          const address = addressOf(place);
          if (!Number.isInteger(address) || writes.has(place)) continue;
          if (!read.has(address)) read.set(address, new Set());
          read.get(address).add(v);
        }
    }
    for (const address of written) if (read.get(address)?.size > 1) this.#changing.add(address);
  }
  /** Looks for the list among those that an instruction writes into. `here` is the memory right before it. */
  look(kind, here) {
    if (!this.#changing.size || this.#holder) return;
    for (const { effects } of [...this.#blocksOf.get(kind).values()].flat())
      for (const { target } of effects) {
        const v = target && evaluate(target[0], here);
        if (v instanceof Ref && v === here.program) this.#holder = target[0];
      }
  }
  /** Whether the operand `f` of the instruction at `pc` is one of them. */
  has(f, kind, pc) {
    if (!this.#changing.size) return false;
    const read = [...operandsIn(f)];
    if (!read.some((n) => this.#changing.has(pc + n))) return false;
    return isPlain(f) && !read.some((n) => this.#othersOf(kind).has(n));
  }
  /** The operand as a formula that reads the list, or null if nobody knows where that is. */
  asRead(f, pc, byteAt) {
    if (!this.#holder) return null;
    return change(f, (g) => {
      if (g[0] !== 'op') return g;
      const address = pc + g[1];
      return this.#changing.has(address) ? ['cell', this.#holder, num(address)] : num(byteAt(address));
    });
  }
  #othersOf(kind) {
    if (!this.#others.has(kind)) {
      const found = new Set();
      for (const w of [...this.#blocksOf.get(kind).values()].flat()) {
        const whole = [...w.conditions.map(([f]) => f), w.next, ...w.effects.flatMap((e) => e.target ?? [])];
        for (const f of whole) if (f) for (const n of operandsIn(f)) found.add(n);
        for (const f of [w.ends?.returns, ...w.calls.map((c) => c.f), ...w.effects.map((e) => e.f)])
          if (f) for (const n of operandsInPlaces(f)) found.add(n);
      }
      this.#others.set(kind, found);
    }
    return this.#others.get(kind);
  }
}

const partsOf = (f) => f.slice(1).filter(Array.isArray);
const isPlain = (f) => !NOT_PLAIN.has(f[0]) && partsOf(f).every(isPlain);

// How far behind the beginning of its instruction each operand of a formula lies. Formulas share their parts.
function* operandsIn(f, seen = new Set()) {
  if (seen.has(f)) return;
  seen.add(f);
  if (f[0] === 'op') yield f[1];
  else for (const part of partsOf(f)) yield* operandsIn(part, seen);
}
// Those that say where something lies.
function* operandsInPlaces(f, seen = new Set()) {
  if (seen.has(f)) return;
  seen.add(f);
  if (f[0] === 'cell') yield* operandsIn(f);
  else for (const part of partsOf(f)) yield* operandsInPlaces(part, seen);
}
