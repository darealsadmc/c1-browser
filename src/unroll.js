// Loops inside a handler that only the program decides, such as one that reads a text byte by byte: at one address
// they
// always run the same way, so their steps are done here and what is left is what the instruction does.
import { Buffers } from './buffers.js';
import { fold, num } from './flow.js';
import { change, UNKNOWN, walk } from './formula.js';

const str = JSON.stringify;
const MOST = 20000;
class CannotUnroll extends Error {}

// The ways of the instruction at one address without its loops, or null if a loop depends on more than the program.
// `key`: text of the places of a key that moves on at each read -> what they held before the instruction.
// `blocks`: beginning of a loop -> its ways. `lasting`: variables that outlive an instruction.
export function unroll({ ways, pc, opcode, bytes, key }, blocks, lasting, tables) {
  if (!ways.some((w) => typeof w.ends === 'string')) return null;
  if (ways.some((w) => !w.proven)) return null;
  try {
    const out = [];
    for (const way of ways) {
      const run = new Run({ pc, opcode, bytes, key, tables });
      if (!run.goes(way, true)) continue;
      let now = way;
      run.does(now);
      for (let n = 0; typeof now.ends === 'string'; n++) {
        if (n > MOST) throw new CannotUnroll();
        const fits = (blocks.get(now.ends) ?? []).filter((w) => run.goes(w));
        if (fits.length !== 1 || !fits[0].proven) throw new CannotUnroll();
        [now] = fits;
        run.does(now);
      }
      out.push(run.result(way, now, lasting));
    }
    return out;
  } catch (e) {
    if (e instanceof CannotUnroll) return null;
    throw e;
  }
}

class Run {
  #writes = new Map(); // Text of a place -> { place, target, f }
  #calls = [];
  #buffers = new Buffers();
  #conditions = [];
  #end = null;
  constructor(at) {
    this.at = at;
    this.here = undefined;
  }
  #byte(address) {
    const v = this.at.bytes.get(address);
    return v === undefined ? null : num(v);
  }
  #key(place) {
    const v = this.at.key?.get(place);
    return v === undefined || v === UNKNOWN ? null : num(v);
  }
  #fill(f, calls = this.#calls.length) {
    const { pc, opcode } = this.at;
    return fold(
      change(f, (g) => {
        const [op, a] = g;
        if (op === 'pc') return num(pc + a);
        if (op === 'opcode') return num(opcode);
        if (op === 'op') return this.#byte(pc + a) ?? g;
        if (op === 'here' || op === 'at') {
          if (this.here === undefined) throw new CannotUnroll();
          return op === 'here' ? num(this.here + a) : (this.#byte(this.here + a) ?? g);
        }
        if (op === 'result') return ['result', a + calls];
        if (op === 'var') return this.#writes.get(str(g))?.f ?? this.#key(str(g)) ?? g;
        if (op !== 'cell') return g;
        return this.#read(['cell', fold(g[1]), fold(g[2])]);
      }),
    );
  }
  // A place in memory, with what this instruction has already written there.
  #read(g) {
    const written = this.#writes.get(str(g));
    if (written) return written.f;
    const key = this.#key(str(g));
    if (key) return key;
    const byte = this.#buffers.read(g.slice(1));
    if (byte) return byte;
    for (const [place, { target }] of this.#writes) {
      if (!target || this.at.key?.has(place)) continue;
      const [object, key] = target;
      const others = object[0] === 'object' && g[1][0] === 'object' && object[1] !== g[1][1];
      const apart = str(object) === str(g[1]) && key[0] === 'num' && g[2][0] === 'num';
      if (!others && !apart) throw new CannotUnroll();
    }
    return g;
  }
  // Whether it can go this way. Only the first way of all may depend on more than the program.
  goes(way, mayBeOpen) {
    for (const [f, answer] of way.conditions) {
      if (f[0] === 'threw') return false;
      const g = this.#fill(f);
      if (g[0] === 'num' && !!g[1] !== answer) return false;
      // Checks of the interpreter itself are kept as conditions of the whole instruction.
      if (g[0] !== 'num' && !mayBeOpen && !this.at.tables.isTable(this.at.tables.formula(g))) throw new CannotUnroll();
    }
    return true;
  }
  does(way) {
    const before = this.#calls.length;
    const conditions = way.conditions.map(([f, answer]) => [this.#fill(f, before), answer]);
    this.#conditions.push(...conditions.filter(([f]) => f[0] !== 'num'));
    const calls = way.calls.map((c, n) => {
      const f = this.#fill(c.f, before);
      this.#buffers.call(before + n, f);
      return { ...c, f };
    });
    const effects = way.effects.map((e) => {
      const target = e.target?.map((t) => this.#fill(t, before)) ?? null;
      return { place: e.place, target, f: this.#fill(e.f, before), since: e.since + before };
    });
    const next = way.next && this.#fill(way.next, before);
    const returns = way.ends?.returns && this.#fill(way.ends.returns, before);
    const here = way.here ? this.#fill(way.here, before) : num(UNKNOWN);
    this.#calls.push(...calls);
    for (const e of effects) {
      this.#writes.set(str(e.target ? ['cell', ...e.target] : ['var', e.place]), e);
      if (e.target) this.#buffers.write(e.target, e.f);
    }
    this.here = typeof here[1] === 'number' ? here[1] : undefined;
    this.#end = { next, ends: returns ? { returns } : way.ends };
  }
  result(first, last, lasting) {
    const all = [...this.#writes.values()].filter((e) => e.target || lasting.has(e.place));
    const { effects, calls, renumber } = this.#withoutBuffers(all);
    return {
      ...last,
      first,
      path: first.path,
      conditions: this.#conditions.map(([f, answer]) => [renumber(f), answer]),
      effects,
      calls,
      next: this.#end.next && renumber(this.#end.next),
      ends: this.#end.ends?.returns ? { returns: renumber(this.#end.ends.returns) } : this.#end.ends,
    };
  }
  // Buffers that nothing is left of but the number they gave are gone, with all that was written into them.
  #withoutBuffers(effects) {
    const madeIn = (f) => f?.[0] === 'result' && this.#buffers.has(f[1]);
    const used = new Set();
    const use = (f) => {
      for (const g of f ? walk(f) : []) {
        if (g[0] !== 'result' || used.has(g[1])) continue;
        used.add(g[1]);
        use(this.#calls[g[1]].f);
      }
    };
    this.#calls.forEach(({ f }, n) => !this.#buffers.has(n) && use(f));
    for (const [f] of this.#conditions) use(f);
    use(this.#end.next);
    use(this.#end.ends?.returns);
    for (const e of effects) if (!madeIn(e.target?.[0])) [e.f, ...(e.target ?? [])].forEach(use);
    // A view that is used takes the writes into all others with it: they may share their bytes.
    const isGone = (n) => this.#buffers.has(n) && ![...used].some((u) => this.#buffers.has(u));
    const numbers = new Map();
    this.#calls.forEach((_, n) => !isGone(n) && numbers.set(n, numbers.size));
    const renumber = (f) => change(f, (g) => (g[0] === 'result' ? ['result', numbers.get(g[1])] : g));
    return {
      renumber,
      calls: this.#calls.filter((_, n) => !isGone(n)).map((c) => ({ ...c, f: renumber(c.f) })),
      effects: effects
        .filter((e) => !madeIn(e.target?.[0]) || !isGone(e.target[0][1]))
        .map((e) => ({
          ...e,
          target: e.target?.map(renumber) ?? null,
          f: renumber(e.f),
          since: this.#calls.slice(0, e.since).filter((_, n) => !isGone(n)).length,
        })),
    };
  }
}
