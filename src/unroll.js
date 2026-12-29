// Loops inside a handler that only the program decides, such as one that reads a text byte by byte: at one address
// they always run the same way, so their steps are done here and what is left is what the instruction does.
//
// Others depend on what the program holds as well, such as a search for a variable from scope to scope. Of these there
// is one way for each path that was recorded, with the questions it answered on the path as its conditions.
import { Buffers } from './buffers.js';
import { fold, num } from './flow.js';
import { change, sizeOf, UNKNOWN, walk } from './formula.js';
import { isEntry } from './operands.js';
import { Ref } from './shadow.js';

const str = JSON.stringify;
const MOST = 20000;
const PATHS = 8; // Recorded at one address
const ROUNDS = 32; // Of a loop that depends on what the program holds
const LARGEST = 50_000; // Parts of a formula. Each round can double it, and nobody reads one of this size
const LOOKS = new Set(['in', 'hasOwn', 'hasOwnProperty']);
class CannotUnroll extends Error {}

// The ways of the instruction at one address without its loops, or null if a loop depends on more than the program.
// `key`: text of the places of a key that moves on at each read -> what they held before the instruction.
// `blocks`: beginning of a loop -> its ways. `lasting`: variables that outlive an instruction. `paths`: the lists of
// ways that were recorded here, one behind the other.
const isMaking = (f) => f?.[0] === 'new' || f?.[0] === 'fresh' || (f?.[0] === 'call' && f[1] === 'Array');
const COUNTS = new Set(['-', '*', '%', '&', '|', '^', '<<', '>>', '>>>', 'neg', '~']);
const isCount = (f) =>
  (f[0] === 'num' && typeof f[1] === 'number') ||
  (f[0] === 'cell' && f[2][1] === 'length') ||
  (f[0] === '+' ? isCount(f[1]) && isCount(f[2]) : COUNTS.has(f[0]));
const isName = (f) => f[0] === 'num' && typeof f[1] === 'string';
const offsetOf = (f) => (f[0] === '+' && f[2][0] === 'num' ? [str(f[1]), f[2][1]] : [str(f), 0]);
// Whether two keys of one object never name the same place.
function isOtherKey(a, b) {
  if (a[0] === 'num' && b[0] === 'num') return String(a[1]) !== String(b[1]);
  if ((isName(a) && isCount(b)) || (isName(b) && isCount(a))) return true;
  const [[base, x], [other, y]] = [offsetOf(a), offsetOf(b)];
  return base === other && x !== y && isCount(a) && isCount(b);
}

export function unroll(n, blocks, lasting, tables) {
  if (!n.ways.some((w) => typeof w.ends === 'string')) return null;
  if (n.ways.some((w) => !w.proven)) return null;
  return orNull(() => decided(n, blocks, lasting, tables)) ?? orNull(() => recorded(n, lasting, tables));
}
function orNull(make) {
  try {
    return make();
  } catch (e) {
    if (e instanceof CannotUnroll) return null;
    throw e;
  }
}
// The program alone decides.
function decided(n, blocks, lasting, tables) {
  const out = [];

  for (const way of n.ways) {
    const run = new Run(n, tables);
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
}
function recorded(n, lasting, tables) {
  const paths = [...(n.paths?.values() ?? [])];
  if (!paths.length || paths.length > PATHS) return null;
  return paths.map((path) => {
    if (path.length > ROUNDS || path.some((w) => !w?.proven)) throw new CannotUnroll();
    const run = new Run(n, tables);
    for (const way of path) {
      if (!run.goes(way, true)) throw new CannotUnroll();
      run.does(way);
    }
    return { ...run.result(path[0], path.at(-1), lasting), wasRecorded: true };
  });
}

class Run {
  #writes = new Map(); // Text of a place -> { place, target, f }
  #calls = [];
  #buffers = new Buffers();
  #conditions = [];
  #end = null;
  constructor({ pc, opcode, bytes, key, operands }, tables) {
    this.at = { pc, opcode, bytes, key, operands, tables };
    this.here = undefined;
  }
  #byte(address) {
    const v = this.at.bytes.get(address);
    return v === undefined || v instanceof Ref ? null : num(v);
  }
  #entry(f) {
    const v = this.at.operands.get(str(f));
    return v === undefined || v === UNKNOWN || v instanceof Ref ? null : num(v);
  }
  #key(place) {
    const v = this.at.key?.get(place);
    return v === undefined || v === UNKNOWN ? null : num(v);
  }
  #fill(f, calls = this.#calls.length) {
    const { pc, opcode } = this.at;
    const filled = fold(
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
        if (LOOKS.has(op) || (op === 'call' && LOOKS.has(a))) this.#isUntouched(g);
        if (op !== 'cell') return g;
        if (isEntry(g)) return this.#entry(g) ?? g;
        return this.#read(['cell', fold(g[1]), fold(g[2])]);
      }),
    );
    if (sizeOf(filled) > LARGEST) throw new CannotUnroll();
    return filled;
  }
  // Whether two formulas stand for different objects. A list made by this instruction is none that was there before,
  // and what is still a place in memory here was read there before the instruction.
  #isApart(a, b) {
    const isNew = ([op, n]) => op === 'result' && isMaking(this.#calls[n]?.f);
    const { tables } = this.at;
    if (isNew(a) && isNew(b)) return a[1] !== b[1];
    if (isNew(a) || isNew(b)) return ['cell', 'var', 'object'].includes(isNew(a) ? b[0] : a[0]);
    if (a[0] === 'cell' && tables.isKept(b)) return true;
    if (b[0] === 'cell' && tables.isKept(a)) return true;
    return tables.isApart(a, b);
  }
  // A question about an object is asked before the instruction, so nothing may have written into it since.
  #isUntouched(f) {
    const asked = f[1] === 'hasOwn' ? f[3] : f[2];
    const isOther = ({ target }) => !target || this.#isApart(target[0], asked);
    if (![...this.#writes.values()].every(isOther)) throw new CannotUnroll();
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
      const isOther = str(object) === str(g[1]) ? isOtherKey(key, g[2]) : this.#isApart(object, g[1]);
      if (!isOther) throw new CannotUnroll();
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
      return { ...e, target, f: this.#fill(e.f, before), since: e.since + before };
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
