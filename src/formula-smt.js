// Two formulas as a question for a solver: is there an input for which they differ? In the language SMT-LIB 2.6, with
// numbers of a fixed count of bits.
//
// JavaScript calculates with fractions, so nothing here is taken for granted. Every part carries the lowest and highest
// whole number it can be, gets as many bits as that needs, and is exact. Where a result could pass 2 ** 53, the numbers
// of JavaScript would be rounded; where one could be a fraction or an error, there is no such number. Then this throws
// an Unprovable, whose message says why.
import { inside, isCalculated } from './expression.js';
import { text } from './formula.js';

const SAFE = 2n ** 53n;
const WIDEST = 1024; // Bits of a BigInt
const RANGES = {
  bool: null,
  u8: [0n, 255n],
  u16: [0n, 65535n],
  i32: [-(2n ** 31n), 2n ** 31n - 1n],
  u32: [0n, 2n ** 32n - 1n],
  i64: [-(2n ** 63n), 2n ** 63n - 1n],
  u64: [0n, 2n ** 64n - 1n],
};
const [LOW32, HIGH32] = RANGES.i32;

export class Unprovable extends Error {
  name = 'Unprovable';
}
const no = (why) => {
  throw new Unprovable(why);
};

const min = (...all) => all.reduce((a, b) => (b < a ? b : a));
const max = (...all) => all.reduce((a, b) => (b > a ? b : a));
// Bits for all numbers from `lo` to `hi`, with one for the sign.
function widthOf(lo, hi) {
  const bits = (n) => (n < 0n ? -n - 1n : n).toString(2).replace(/^0$/, '').length;
  return Math.max(bits(lo), bits(hi)) + 1;
}
const constant = (n, w) => `(_ bv${BigInt.asUintN(w, n)} ${w})`;

/**
 * { question, names }: the text for the solver, and the name of each unknown value in it with its kind. `kinds` says
 * for each unknown value which numbers it can be: i32, u32, u16, u8, bool, and i64 or u64 for a BigInt. `rules`:
 * unknown values that are one value when their keys are the same, [[f, g, keys of f, keys of g]].
 */
export function asQuestion(a, b, unknowns, kinds, rules = []) {
  const writer = new Writer(unknowns, kinds);
  for (const rule of rules) writer.relate(...rule);
  const [x, y] = [writer.part(a), writer.part(b)];
  if (x.kind !== y.kind) no(`one is a ${x.kind} and the other a ${y.kind}`);
  return {
    question: [...writer.head, ...writer.lines, `(assert (not ${writer.areEqual(x, y)}))`].join('\n'),
    names: writer.names,
  };
}

class Writer {
  head = [];
  lines = [];
  names = new Map(); // Text of an unknown value -> { name, kind }
  #done = new Map(); // Text of a formula -> its part
  constructor(unknowns, kinds) {
    this.kinds = kinds;
    for (const key of unknowns.keys()) {
      const kind = kinds[key];
      const range = RANGES[kind];
      if (range === undefined) no(`${key} can be any ${kind === 'text' ? 'text' : 'number'}`);
      const name = `x${this.names.size}`;
      this.names.set(key, { name, kind });
      if (kind === 'bool') {
        this.head.push(`(declare-const ${name} Bool)`);
        this.#done.set(key, { kind: 'bool', t: name });
        continue;
      }
      const isSigned = range[0] < 0n;
      const w = widthOf(...range) - (isSigned ? 0 : 1);
      this.head.push(`(declare-const ${name} (_ BitVec ${w}))`);
      const t = isSigned ? name : `((_ zero_extend 1) ${name})`;
      this.#done.set(key, { kind: /64$/.test(kind) ? 'bigint' : 'number', lo: range[0], hi: range[1], t });
    }
  }

  /** { kind: 'number' | 'bigint' | 'bool', lo, hi, t }: `t` has the bits that widthOf(lo, hi) says. */
  part(f) {
    const key = text(f);
    if (!this.#done.has(key)) this.#done.set(key, this.#named(this.#make(f)));
    return this.#done.get(key);
  }
  // Used more than once, a part is written only once.
  #named(p) {
    if (!/^\(/.test(p.t) || /^\(_ bv/.test(p.t)) return p;
    const name = `p${this.lines.length}`;
    const sort = p.kind === 'bool' ? 'Bool' : `(_ BitVec ${widthOf(p.lo, p.hi)})`;
    this.lines.push(`(define-fun ${name} () ${sort} ${p.t})`);
    return { ...p, t: name };
  }
  // A rule that cannot be written is left out. Then an answer of the solver can be an input that does not exist, which
  // is seen when it is calculated, and a proof is still one.
  relate(f, g, first, second) {
    const plain = (k) => (k[0] === 'num' && String(Number(k[1])) === k[1] ? ['num', Number(k[1])] : k);
    try {
      const [x, y] = [this.part(f), this.part(g)];
      const keys = first.map((k, n) => [this.part(plain(k)), this.part(plain(second[n]))]);
      if ([[x, y], ...keys].some(([p, q]) => (p.kind === 'bool') !== (q.kind === 'bool'))) return;
      const isOne = keys.map(([p, q]) => this.areEqual(p, q)).join(' ');
      this.lines.push(`(assert (=> (and true ${isOne}) ${this.areEqual(x, y)}))`);
    } catch (e) {
      if (!(e instanceof Unprovable)) throw e;
    }
  }
  areEqual(x, y) {
    if (x.kind === 'bool') return `(= ${x.t} ${y.t})`;
    const w = Math.max(widthOf(x.lo, x.hi), widthOf(y.lo, y.hi));
    return `(= ${this.#bits(x, w)} ${this.#bits(y, w)})`;
  }

  // The lowest `w` bits, or more bits for the same number.
  #bits(p, w) {
    const own = widthOf(p.lo, p.hi);
    if (own === w) return p.t;
    return own < w ? `((_ sign_extend ${w - own}) ${p.t})` : `((_ extract ${w - 1} 0) ${p.t})`;
  }
  // A number that is known to lie from `lo` to `hi`, out of `w` bits.
  #within(kind, lo, hi, t, w) {
    if (kind === 'number' && (lo < -SAFE || hi > SAFE)) no('a result can pass 2 ** 53, where numbers are rounded');
    const own = widthOf(lo, hi);
    if (own > WIDEST) no(`a BigInt here can need more than ${WIDEST} bits`);
    if (own > w) return { kind, lo, hi, t: `((_ sign_extend ${own - w}) ${t})` };
    return { kind, lo, hi, t: own === w ? t : `((_ extract ${own - 1} 0) ${t})` };
  }
  #number(n, kind = 'number') {
    return { kind, lo: n, hi: n, t: constant(n, widthOf(n, n)) };
  }
  // What an operator for numbers takes.
  #given(p) {
    if (p.kind !== 'bool') return p;
    return { kind: 'number', lo: 0n, hi: 1n, t: `(ite ${p.t} ${constant(1n, 2)} ${constant(0n, 2)})` };
  }
  #isTrue(p) {
    return p.kind === 'bool' ? p.t : `(not (= ${p.t} ${constant(0n, widthOf(p.lo, p.hi))}))`;
  }

  #make(f) {
    const [op] = f;
    if (op === 'num') return this.#constant(f[1]);
    if (!isCalculated(f, this.kinds)) no(`${text(f)} is not understood`);
    if (op === 'call') return this.#call(f);
    if (op === '?') return this.#choose(this.part(f[1]), this.part(f[2]), this.part(f[3]));
    if (op === '&&' || op === '||') {
      const [x, y] = [this.part(f[1]), this.part(f[2])];
      return op === '&&' ? this.#choose(x, y, x) : this.#choose(x, x, y);
    }
    const all = inside(f).map((g) => this.part(g));
    if (op === '!') return { kind: 'bool', t: `(not ${this.#isTrue(all[0])})` };
    if (op === 'bool') return { kind: 'bool', t: this.#isTrue(all[0]) };
    if (/^[<>=!]=*$/.test(op)) return this.#compare(op, ...all);
    const [x, y] = all.map((p) => this.#given(p));
    if (y && x.kind !== y.kind) no('a BigInt and a number are mixed, which is an error');
    if (op in CASTS || op === 'number') return this.#cast(op, x);
    if (op === 'neg') return this.#sum(this.#number(0n, x.kind), x, 'bvsub');
    if (op === 'not') return this.#sum(this.#number(-1n, x.kind), this.#whole(x), 'bvsub');
    if (op === '+') return this.#sum(x, y, 'bvadd');
    if (op === '-') return this.#sum(x, y, 'bvsub');
    if (op === '*') return this.#product(x, y);
    if (op === '%') return this.#rest(x, y);
    if (op === '&' || op === '|' || op === '^') return this.#bitwise(op, this.#whole(x), this.#whole(y));
    if (op === '<<' || op === '>>' || op === '>>>') return this.#shift(op, x, y);
    if (op === 'imul') {
      const t = `(bvmul ${this.#bits(x, 32)} ${this.#bits(y, 32)})`;
      return x.kind === 'number'
        ? { kind: 'number', lo: LOW32, hi: HIGH32, t }
        : no('Math.imul of a BigInt is an error');
    }
    return no(op === '/' && x.kind === 'number' ? 'a division can give a fraction' : `${op} is not translated`);
  }
  #constant(v) {
    if (typeof v === 'boolean') return { kind: 'bool', t: String(v) };
    if (typeof v === 'bigint') return this.#number(v, 'bigint');
    if (Number.isSafeInteger(v)) return this.#number(BigInt(v));
    return no(typeof v === 'string' ? 'it has a text in it' : `it has ${v} in it`);
  }
  #choose(test, x, y) {
    if (x.kind !== y.kind) no('it gives a different kind of value depending on a condition');
    if (x.kind === 'bool') return { kind: 'bool', t: `(ite ${this.#isTrue(test)} ${x.t} ${y.t})` };
    const [lo, hi] = [min(x.lo, y.lo), max(x.hi, y.hi)];
    const w = widthOf(lo, hi);
    return { kind: x.kind, lo, hi, t: `(ite ${this.#isTrue(test)} ${this.#bits(x, w)} ${this.#bits(y, w)})` };
  }
  #compare(op, a, b) {
    if (/^[=!]==$/.test(op) && a.kind !== b.kind) return { kind: 'bool', t: String(op === '!==') };
    const [x, y] = [this.#given(a), this.#given(b)];
    const w = Math.max(widthOf(x.lo, x.hi), widthOf(y.lo, y.hi));
    const [s, t] = [this.#bits(x, w), this.#bits(y, w)];
    const name = { '<': 'bvslt', '>': 'bvsgt', '<=': 'bvsle', '>=': 'bvsge' }[op];
    if (name) return { kind: 'bool', t: `(${name} ${s} ${t})` };
    return { kind: 'bool', t: op[0] === '=' ? `(= ${s} ${t})` : `(not (= ${s} ${t}))` };
  }
  #sum(x, y, name) {
    const [lo, hi] = name === 'bvadd' ? [x.lo + y.lo, x.hi + y.hi] : [x.lo - y.hi, x.hi - y.lo];
    const w = Math.max(widthOf(lo, hi), widthOf(x.lo, x.hi), widthOf(y.lo, y.hi));
    return this.#within(x.kind, lo, hi, `(${name} ${this.#bits(x, w)} ${this.#bits(y, w)})`, w);
  }
  #product(x, y) {
    const ends = [x.lo * y.lo, x.lo * y.hi, x.hi * y.lo, x.hi * y.hi];
    const [lo, hi] = [min(...ends), max(...ends)];
    const w = Math.max(widthOf(lo, hi), widthOf(x.lo, x.hi), widthOf(y.lo, y.hi));
    return this.#within(x.kind, lo, hi, `(bvmul ${this.#bits(x, w)} ${this.#bits(y, w)})`, w);
  }
  // The sign is that of the first, in JavaScript and in bvsrem.
  #rest(x, y) {
    if (y.lo <= 0n && y.hi >= 0n) no('it can divide by zero');
    const most = max(-y.lo, y.hi) - 1n;
    const w = Math.max(widthOf(x.lo, x.hi), widthOf(y.lo, y.hi)) + 1;
    const [lo, hi] = [max(min(x.lo, 0n), -most), min(max(x.hi, 0n), most)];
    return this.#within(x.kind, lo, hi, `(bvsrem ${this.#bits(x, w)} ${this.#bits(y, w)})`, w);
  }
  // A number as the operators for bits take it: cut to 32 bits with a sign. A BigInt stays as it is.
  #whole(x) {
    if (x.kind === 'bigint' || (x.lo >= LOW32 && x.hi <= HIGH32)) return x;
    return this.#named({ kind: 'number', lo: LOW32, hi: HIGH32, t: this.#bits(x, 32) });
  }
  #bitwise(op, x, y) {
    const w = Math.max(widthOf(x.lo, x.hi), widthOf(y.lo, y.hi));
    let [lo, hi] = [-(2n ** BigInt(w - 1)), 2n ** BigInt(w - 1) - 1n];
    if (op === '&' && (x.lo >= 0n || y.lo >= 0n))
      [lo, hi] = [0n, min(...[x, y].filter((p) => p.lo >= 0n).map((p) => p.hi))]; // prettier-ignore
    else if (x.lo >= 0n && y.lo >= 0n) lo = 0n;
    const name = { '&': 'bvand', '|': 'bvor', '^': 'bvxor' }[op];
    return this.#within(x.kind, lo, hi, `(${name} ${this.#bits(x, w)} ${this.#bits(y, w)})`, w);
  }
  #shift(op, x, y) {
    if (x.kind === 'bigint') return this.#shiftBig(op, x, y);
    // Only the lowest five bits of the count matter.
    const count = y.lo === y.hi ? BigInt.asUintN(5, y.lo) : null;
    const by = count === null ? `(bvand ${this.#bits(y, 32)} ${constant(31n, 32)})` : constant(count, 32);
    if (op === '>>>') {
      const t = `((_ zero_extend 1) (bvlshr ${this.#bits(x, 32)} ${by}))`;
      const top = x.lo >= 0n && x.hi < 2n ** 32n ? x.hi : 2n ** 32n - 1n;
      return this.#within('number', 0n, top >> (count ?? 0n), t, 33);
    }
    const a = this.#whole(x);
    if (op === '>>') {
      const [lo, hi] = count === null ? [min(a.lo, 0n), max(a.hi, 0n)] : [a.lo >> count, a.hi >> count];
      return this.#within('number', lo, hi, `(bvashr ${this.#bits(a, 32)} ${by})`, 32);
    }
    const isKept = count !== null && a.lo << count >= LOW32 && a.hi << count <= HIGH32;
    const [lo, hi] = isKept ? [a.lo << count, a.hi << count] : [LOW32, HIGH32];
    return this.#within('number', lo, hi, `(bvshl ${this.#bits(a, 32)} ${by})`, 32);
  }
  #shiftBig(op, x, y) {
    if (op === '>>>') no('>>> of a BigInt is an error');
    if (y.lo !== y.hi) no('a BigInt is shifted by a count that is not fixed');
    const left = op === '<<' ? y.lo : -y.lo;
    if (left > BigInt(WIDEST) || left < -BigInt(2 * WIDEST)) no('a BigInt is shifted too far');
    const [lo, hi] = left >= 0n ? [x.lo << left, x.hi << left] : [x.lo >> -left, x.hi >> -left];
    const w = Math.max(widthOf(lo, hi), widthOf(x.lo, x.hi), left < 0n ? widthOf(0n, -left) : 0);
    if (w > WIDEST) no(`a BigInt here can need more than ${WIDEST} bits`);
    const by = constant(left < 0n ? -left : left, w);
    return this.#within('bigint', lo, hi, `(${left < 0n ? 'bvashr' : 'bvshl'} ${this.#bits(x, w)} ${by})`, w);
  }
  #cast(op, x) {
    if (op === 'number' || op === 'f64') {
      if (x.kind === 'number') return x;
      if (op === 'f64') no('a BigInt is put where a number has to be');
      return this.#within('number', x.lo, x.hi, x.t, widthOf(x.lo, x.hi));
    }
    if (x.kind === 'bigint') no('a BigInt and a number are mixed, which is an error');
    return this.#cut(x, ...CASTS[op]);
  }
  // The lowest bits as a number with or without a sign.
  #cut(x, isSigned, size) {
    const n = BigInt(size);
    const [lo, hi] = isSigned ? [-(2n ** (n - 1n)), 2n ** (n - 1n) - 1n] : [0n, 2n ** n - 1n];
    if (x.lo >= lo && x.hi <= hi) return x;
    const low = this.#bits(x, size);
    return { kind: x.kind, lo, hi, t: isSigned ? low : `((_ zero_extend 1) ${low})` };
  }
  #call([, name, , ...given]) {
    if (name === 'asUintN' || name === 'asIntN') {
      const size = given[0]?.[0] === 'num' ? given[0][1] : NaN;
      if (!Number.isInteger(size) || size < 1 || size > WIDEST) no(`${name} with a size that is not fixed`);
      const x = this.part(given[1]);
      return x.kind === 'bigint' ? this.#cut(x, name === 'asIntN', size) : no(`${name} of a number is an error`);
    }
    const all = given.map((g) => this.#given(this.part(g)));
    if (name === 'BigInt' && all.length === 1) return { ...all[0], kind: 'bigint' };
    if (name === 'Number' && all.length === 1) return this.#cast('number', all[0]);
    if (all.some((p) => p.kind !== 'number')) no('a function of Math is given a BigInt, which is an error');
    if (['floor', 'ceil', 'trunc', 'round'].includes(name) && all.length === 1) return all[0];
    if (name === 'abs' && all.length === 1) {
      const minus = this.#sum(this.#number(0n), all[0], 'bvsub');
      const isBelow = this.#compare('<', all[0], this.#number(0n));
      const most = max(-all[0].lo, all[0].hi);
      const { t, lo, hi } = this.#choose(isBelow, minus, all[0]);
      return this.#within('number', 0n, most, t, widthOf(lo, hi));
    }
    if ((name === 'min' || name === 'max') && all.length) {
      return all.reduce((x, y) => this.#named(this.#choose(this.#compare(name === 'min' ? '<' : '>', x, y), x, y)));
    }
    return no(`${name} is not translated`);
  }
}
const CASTS = {
  i8: [true, 8],
  u8: [false, 8],
  i16: [true, 16],
  u16: [false, 16],
  i32: [true, 32],
  u32: [false, 32],
};
