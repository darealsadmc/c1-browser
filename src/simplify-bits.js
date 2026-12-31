// Shorter formulas for mixed bit arithmetic, such as x + y for (x ^ y) + 2 * (x & y).
//
// Short formulas are guessed in two ways: every small one is built and compared on a few inputs, and one that is a sum
// of bitwise parts is read off its values for 0 and -1. A guess is only a guess. src/equal.js decides, and an input
// that refutes one is remembered, so the next guess is a better one.
import { inputsFor } from './chosen-inputs.js';
import { equal, isEqual, kindsOf, tryOut, withNames } from './equal.js';
import { calculate, inside, operate, unknownsOf } from './expression.js';
import { text, walk } from './formula.js';
import { callsIn } from './readings.js';

const FIRST = 24; // Inputs for comparing guesses
const UNKNOWNS = 4; // More than so many make too many small formulas
const MOST_KEPT = 20_000; // Small formulas that give different things
const MOST_BUILT = 400_000;
const MOST_BIG = 40_000; // The same for BigInts, which take ten times as long
const OPERATORS = 3; // In the formulas that are built
const GUESSES = 6; // That may be refuted before a part is left as it is
const LARGEST = 400; // Parts of a formula that is looked at as a whole

export const sizeOf = (f) => (f[0] === 'var' || f[0] === 'num' ? 1 : inside(f).reduce((n, g) => n + sizeOf(g), 1));

const TWO = ['+', '-', '^', '&', '|', '*', '<<', '>>>', '>>', 'imul'];
const COMMUTES = new Set(['+', '^', '&', '|', '*', 'imul']);
const HUGE = 2n ** 130n; // A BigInt that no short formula for 64 bits needs
const failed = Symbol('error');
const safely = (go) => {
  try {
    return go();
  } catch {
    return failed;
  }
};
const keyOf = (values) => values.map((v) => (v === failed ? '!' : `${typeof v}${v}`)).join();

// All small formulas, those with the fewest operators first, and only one of those that give the same.
class Builder {
  #levels = [];
  #seen = new Set();
  built = 0;
  constructor(leaves, inputs, kinds, most) {
    this.most = most;
    this.#levels[0] = [];
    for (const f of leaves) {
      const values = inputs.map((v) => safely(() => calculate(f, v, kinds)));
      this.#keep(0, f, values);
    }
  }
  #keep(level, f, values) {
    if (values.some((v) => v === failed || (typeof v === 'bigint' && (v > HUGE || v < -HUGE)))) return null;
    const key = keyOf(values);
    if (this.#seen.has(key)) return null;
    this.#seen.add(key);
    const entry = { f, values, key };
    this.#levels[level].push(entry);
    return entry;
  }
  *all() {
    yield* this.#levels[0];
    for (let level = 1; level <= OPERATORS; level++) {
      this.#levels[level] = [];
      for (const { f, values } of this.#levels[level - 1])
        for (const op of ['not', 'neg']) yield* this.#made(level, [op, f], values);
      for (let left = 0; left < level; left++) {
        for (const a of this.#levels[left])
          for (const b of this.#levels[level - 1 - left])
            for (const op of TWO) {
              if (COMMUTES.has(op) && left > level - 1 - left) continue;
              yield* this.#made(level, [op, a.f, b.f], a.values, b.values);
              if (this.built > this.most || this.#seen.size > MOST_KEPT) return;
            }
      }
    }
  }
  *#made(level, f, a, b) {
    this.built++;
    const values = a.map((v, n) => safely(() => operate(f[0], v, b?.[n])));
    const entry = this.#keep(level, f, values);
    if (entry) yield entry;
  }
}

const ZERO = ['num', 0];
const STAND_IN = '(part)';
const PARTS = 4; // Repeated parts that are tried
const replaced = (f, key, by) =>
  text(f) === key ? by : f.map((g, n) => (n && Array.isArray(g) ? replaced(g, key, by) : g));
const isConstant = (g) => g[0] === 'num' && typeof g[1] !== 'string';
const constantsOf = (f) => [...walk(f)].filter(isConstant).map((g) => g[1]);

// c + c1 * x + c2 * y + c3 * (x & y) and so on. With every unknown 0 or -1, all bits are the same, and each value gives
// one more of the constants.
function sumOfBits(f, names, kinds) {
  if (names.some((name) => kinds[name] !== 'i32')) return null;
  const at = (chosen) => calculate(f, new Map(names.map((name, n) => [name, (chosen >> n) & 1 ? -1 : 0])), kinds);
  const first = safely(() => at(0));
  if (!Number.isInteger(first)) return null;
  const factors = [];
  for (let chosen = 1; chosen < 1 << names.length; chosen++) {
    const value = safely(() => at(chosen));
    if (!Number.isInteger(value)) return null;
    let factor = first - value;
    for (const [part, c] of factors) if ((part & chosen) === part) factor -= c;
    if (factor) factors.push([chosen, factor]);
  }
  let sum = null;
  const add = (c, g) => {
    const size = Math.abs(c);
    const part = size === 1 ? g : ['*', g, ['num', size]];
    if (!sum) sum = c < 0 ? ['neg', part] : part;
    else sum = [c < 0 ? '-' : '+', sum, part];
  };
  for (const [chosen, c] of factors) {
    const those = names.filter((_, n) => (chosen >> n) & 1).map((name) => ['var', name]);
    add(c, those.reduce((a, b) => ['&', a, b])); // prettier-ignore
  }
  if (!sum) return ['num', first];
  return first ? [first < 0 ? '-' : '+', sum, ['num', Math.abs(first)]] : sum;
}

// The same cut to a number of bits, which would otherwise count as one more operator: [formula, what it does].
function cutsOf(f, to, isBig) {
  if (!isBig) return [[['|', to, ZERO], (v) => operate('|', v, 0)], [['>>>', to, ZERO], (v) => operate('>>>', v, 0)]]; // prettier-ignore
  const [op, name, , size] = f;
  if (op !== 'call' || !/^as(Int|Uint)N$/.test(name) || size[0] !== 'num') return [];
  return [[['call', name, null, size, to], (v) => safely(() => BigInt[name](size[1], v))]];
}

class Simplifier {
  proven = []; // { from, to }
  open = []; // Shorter ones that nobody could prove: { from, to, verdict, cases, why }
  #done = new Map();
  // `calls`: unknown values that are calls. Around one nothing is changed, because it can give something else each
  // time and change what is read after it.
  constructor(kinds, calls, options) {
    Object.assign(this, { kinds, calls, options });
  }

  /** The formula with every part that has a shorter form replaced by it. */
  async simpler(f) {
    const key = text(f);
    if (this.#done.has(key)) return this.#done.get(key);
    let out = f;
    if (inside(f).length) {
      out = await this.#shorter(f);
      if (out === f) {
        const parts = [];
        for (const g of f.slice(1)) parts.push(Array.isArray(g) ? await this.simpler(g) : g);
        const next = [f[0], ...parts];
        // With shorter parts the whole may be in reach now.
        out = text(next) === key ? f : await this.#shorter(next);
      }
    }
    this.#done.set(key, out);
    return out;
  }

  async #shorter(f) {
    const size = sizeOf(f);
    const names = [...unknownsOf([f], this.kinds).keys()];
    if (size < 3 || size > LARGEST || names.length > UNKNOWNS) return f;
    if (names.some((name) => this.calls.has(name))) return f;
    const mine = Object.fromEntries(names.map((name) => [name, this.kinds[name]]));
    const list = Object.values(mine);
    const inputs = [...inputsFor(list, constantsOf(f), FIRST)].map(
      (v) => new Map(names.map((name, n) => [name, v[n]])),
    );
    const isIt = (to) => sizeOf(to) < size && !tryOut(f, to, mine).counter;
    for (let guess = 0; guess < GUESSES; guess++) {
      const to = this.#guess(f, inputs, mine, size) ?? this.#throughParts(f, size).find(isIt);
      if (!to) return f;
      const found = await equal(f, to, { ...this.options, kinds: this.#those(f, to) });
      if (found.verdict === 'proven') {
        this.proven.push({ from: f, to, by: found.by, ...(found.hasSign && { hasSign: true }) });
        return to;
      }
      if (found.verdict !== 'refuted') {
        const { verdict, cases, why } = found;
        this.open.push({ from: f, to, verdict, cases, why });
        return f;
      }
      inputs.push(new Map(names.map((name) => [name, found.counter.inputs.get(name)])));
    }
    return f;
  }
  #those(...formulas) {
    return Object.fromEntries([...unknownsOf(formulas, this.kinds).keys()].map((name) => [name, this.kinds[name]]));
  }
  // A part that is there several times stands for one value of 32 bits while a guess is made. Whether that was right is
  // seen on the whole formula, like for every other guess.
  #throughParts(f, size) {
    const times = new Map();
    for (const g of walk(f)) if (inside(g).length && g !== f) times.set(text(g), [...(times.get(text(g)) ?? []), g]);
    const repeated = [...times].filter(([, all]) => all.length > 1).sort((p, q) => sizeOf(q[1][0]) - sizeOf(p[1][0]));
    return repeated.slice(0, PARTS).flatMap(([key, [part]]) => {
      const outer = replaced(f, key, ['var', STAND_IN]);
      const names = [...unknownsOf([outer], this.kinds).keys()];
      if (names.length > UNKNOWNS) return [];
      const kinds = Object.fromEntries(names.map((name) => [name, this.kinds[name] ?? 'i32']));
      const list = [...inputsFor(Object.values(kinds), constantsOf(outer), FIRST)];
      const inputs = list.map((v) => new Map(names.map((name, n) => [name, v[n]])));
      const to = this.#guess(outer, inputs, kinds, size);
      return to ? [part, ['|', part, ZERO]].map((g) => replaced(to, STAND_IN, g)) : [];
    });
  }
  #guess(f, inputs, kinds, size) {
    const names = Object.keys(kinds);
    const wanted = inputs.map((v) => safely(() => calculate(f, v, kinds)));
    if (wanted.includes(failed)) return null;
    const fits = (g) => {
      const gives = (v) => safely(() => calculate(g, v, kinds));
      return g && sizeOf(g) < size && inputs.every((v, n) => isEqual(gives(v), wanted[n]));
    };
    if (wanted.every((v) => isEqual(v, wanted[0]))) return ['num', wanted[0]];
    const sum = sumOfBits(f, names, kinds);
    const cut = sum && ['|', sum, ZERO];
    const read = fits(sum) ? sum : fits(cut) ? cut : null;
    if (typeof wanted[0] === 'string') return read;
    const isBig = typeof wanted[0] === 'bigint';
    // The size in asUintN(64, x) is a number, and no part of what is calculated.
    const own = constantsOf(f).filter((c) => (typeof c === 'bigint') === isBig);
    const small = isBig ? [0n, 1n, -1n, 2n] : [0, 1, -1, 2];
    const leaves = [...names.map((name) => ['var', name]), ...[...new Set([...small, ...own])].map((c) => ['num', c])];
    const key = keyOf(wanted);
    for (const entry of new Builder(leaves, inputs, kinds, isBig ? MOST_BIG : MOST_BUILT).all()) {
      if (sizeOf(entry.f) >= Math.min(size, read ? sizeOf(read) : size)) continue;
      if (entry.key === key) return entry.f;
      const cut = cutsOf(f, entry.f, isBig).find(([, go]) => entry.values.every((v, n) => go(v) === wanted[n]));
      if (cut && sizeOf(cut[0]) < size) return cut[0];
    }
    return read;
  }
}

/**
 * { formula, kinds, before, after, proven, open, hasSign? }: the shortest form that was found with every step proven,
 * and in `open` those that are shorter still but only tested. `before` and `after` count operators, numbers and names.
 * `hasSign`: for some inputs the one gives 0 and the other -0, also in a single step of `proven`.
 */
export async function simplify(f, { kinds: chosen, ...options } = {}) {
  const kinds = kindsOf([f], chosen);
  const named = withNames(f, kinds);
  const calls = [...unknownsOf([f], kinds)].filter(([, g]) => callsIn([g], kinds).length);
  const worker = new Simplifier(kinds, new Set(calls.map(([name]) => name)), options);
  const formula = await worker.simpler(named);
  // Each step was right by itself. This looks at all of them together, where 0 and -0 could matter.
  const { counter, hasSign } = tryOut(named, formula, kinds);
  if (counter) return { formula: named, kinds, before: sizeOf(named), after: sizeOf(named), proven: [], open: [] };
  const { proven, open } = worker;
  const isSigned = hasSign || proven.some((p) => p.hasSign);
  return {
    formula,
    kinds,
    before: sizeOf(named),
    after: sizeOf(formula),
    proven,
    open,
    ...(isSigned && { hasSign: true }),
  };
}
