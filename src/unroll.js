// Loops inside a handler that only the program decides, such as one that reads a text byte by byte: at one address
// they
// always run the same way, so their steps are done here and what is left is what the instruction does.
import { fold, num } from './flow.js';
import { change, UNKNOWN } from './formula.js';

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
    for (const { target } of this.#writes.values()) {
      if (!target) continue;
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
    const calls = way.calls.map((c) => ({ ...c, f: this.#fill(c.f, before) }));
    const effects = way.effects.map((e) => {
      const target = e.target?.map((t) => this.#fill(t, before)) ?? null;
      return { place: e.place, target, f: this.#fill(e.f, before), since: e.since + before };
    });
    const next = way.next && this.#fill(way.next, before);
    const returns = way.ends?.returns && this.#fill(way.ends.returns, before);
    const here = way.here ? this.#fill(way.here, before) : num(UNKNOWN);
    this.#calls.push(...calls);
    for (const e of effects) this.#writes.set(str(e.target ? ['cell', ...e.target] : ['var', e.place]), e);
    this.here = typeof here[1] === 'number' ? here[1] : undefined;
    this.#end = { next, ends: returns ? { returns } : way.ends };
  }
  result(first, last, lasting) {
    return {
      ...last,
      first,
      path: first.path,
      conditions: this.#conditions,
      effects: [...this.#writes.values()].filter((e) => e.target || lasting.has(e.place)),
      calls: this.#calls,
      ...this.#end,
    };
  }
}
