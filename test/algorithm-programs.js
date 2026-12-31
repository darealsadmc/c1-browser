// Random programs that calculate known algorithms, each written in one of the many ways that programs and machines
// write them, with a run that keeps every number. A copy can have one number changed, so that it is another algorithm.
// For src/algorithms.js, as blocks of src/flow.js.
import { randomFrom } from '../bench/blind/random.js';
import { tableNamed, valuesOf } from '../src/algorithm-list.js';
import { num } from '../src/formula.js';

const str = JSON.stringify;
const isFormula = Array.isArray;
const u32 = (n) => n >>> 0;
const v = (name) => ['var', name];
const range = (n, f) => Array.from({ length: n }, (_, k) => f(k));
const ALL = 0xffffffff;
const TOO_LONG = new Error('too long');
const PLACES = 100; // Registers for what is in between
const LONGEST = 60000; // Statements of one run

/** Writes one function. `style` says how; `change` is { left: uses of a number until the one that is another, by }. */
class Writer {
  blocks = [];
  busy = new Set();
  constructor(random, style, change, ids) {
    Object.assign(this, { random, style, change, ids });
    this.begin();
  }
  begin() {
    this.block = { id: `b${this.ids.block++}`, pc: this.ids.pc++, body: [], end: {} };
    this.blocks.push(this.block);
    return this.block;
  }
  of(...ways) {
    return this.random.pick(ways)();
  }
  state(name) {
    this.places ??= new Map();
    if (this.style.isList && !this.places.has(name))
      this.places.set(name, ['cell', v('r'), num(PLACES + this.places.size)]);
    return this.style.isList ? this.places.get(name) : v(name);
  }
  // A register that nothing else needs now, mostly one that was used a moment ago
  scratch() {
    const all = range(this.busy.size + this.style.registers, (n) => n).filter((n) => !this.busy.has(n));
    const n = this.random.pick(all.slice(0, this.style.registers));
    this.busy.add(n);
    return this.style.isList ? ['cell', v('r'), num(n)] : v(`t${n}`);
  }
  // A register can be written again as soon as it was read.
  free(f) {
    if (f[0] === 'var' && /^t\d+$/.test(f[1])) this.busy.delete(Number(f[1].slice(1)));
    if (f[0] === 'cell' && f[1][1] === 'r' && f[2][1] < PLACES) this.busy.delete(f[2][1]);
  }
  // ---- Statements
  store(to, f) {
    this.block.body.push({ to, f, pc: this.ids.pc++ });
    return to;
  }
  /** `to = f`, with some of its parts in registers before, as this program is written */
  put(to, f) {
    const parts = this.flat(f, true);
    this.busy.clear();
    return this.store(to, parts);
  }
  /** The same in a variable of its own, so that it can be used twice */
  keep(f) {
    if (f[0] === 'var') return f;
    return this.put(v(`k${this.ids.kept++}`), f);
  }
  flat(f, isWhole) {
    if (f[0] === 'var' || f[0] === 'global' || (f[0] === 'cell' && f[2][0] === 'num')) return f;
    if (f[0] === 'num') return isWhole || !this.isApart(true) ? f : this.store(this.scratch(), f);
    if (f[0] === '?') return isWhole ? f : this.store(this.scratch(), f);
    const parts = f.map((x) => (isFormula(x) ? this.flat(x) : x));
    if (isWhole || !this.isApart(false)) return parts;
    parts.filter(isFormula).forEach((x) => this.free(x));
    return this.store(this.scratch(), parts);
  }
  isApart(isNumber) {
    const { apart } = this.style;
    return apart === 'all' || (apart === 'some' && this.random.below(isNumber ? 5 : 3) === 0);
  }
  loop(count, body) {
    if (this.style.isUnrolled) return range(count, (n) => body(num(n), n));
    const i = v(`i${this.ids.kept++}`);
    this.put(i, num(0));
    const from = this.block;
    const head = this.begin();
    from.end = { go: head.id };
    const first = this.begin();
    body(i);
    this.put(i, ['+', i, num(1)]);
    this.block.end = { go: head.id };
    const after = this.begin();
    head.end = { test: ['<', i, num(count)], yes: { go: first.id }, no: { go: after.id } };
    return null;
  }
  when(test, yes) {
    const from = this.block;
    const inside = this.begin();
    yes();
    const last = this.block;
    const after = this.begin();
    last.end = { go: after.id };
    from.end = { test, yes: { go: inside.id }, no: { go: after.id } };
  }
  // ---- Numbers. One that belongs to the algorithm can be changed.
  own(n) {
    this.ids.numbers++;
    if (!this.change || this.change.left-- !== 0) return n;
    this.change.isDone = true;
    return this.change.by(n);
  }
  // How often something is done. A changed copy does it once more.
  rounds(n) {
    return this.own(n) === n ? n : n + 1;
  }
  number(n) {
    return this.written(this.own(n));
  }
  written(n) {
    const word = u32(n);
    return this.of(
      () => num(word),
      () => num(word | 0),
      () => (this.style.hasTexts ? ['number', num(String(word))] : num(word)),
    );
  }
  // ---- Calculations in the ways that people write them
  word(f) {
    return this.of(
      () => f,
      () => ['|', f, num(0)],
      () => ['>>>', f, num(0)],
      () => ['&', f, num(-1)],
    );
  }
  both(op, a, b) {
    return this.random.below(2) ? [op, a, b] : [op, b, a];
  }
  xor(...all) {
    return all.reduce((a, b) => this.both('^', a, b));
  }
  add(...all) {
    return this.word(all.reduce((a, b) => this.both('+', a, b)));
  }
  addNumber(a, n) {
    const by = this.own(n);
    return this.word(this.of(() => this.both('+', a, this.written(by)), () => ['-', a, this.written(-by)])); // prettier-ignore
  }
  not(a) {
    return this.of(() => ['not', a], () => this.both('^', a, num(-1))); // prettier-ignore
  }
  left(a, n) {
    return ['<<', a, num(this.own(n))];
  }
  right(a, n) {
    return ['>>>', a, num(this.own(n))];
  }
  turn(f, n) {
    return this.turned(f, this.own(n));
  }
  turned(f, by) {
    const x = this.keep(this.word(f));
    const back = this.style.isNegative ? -by : 32 - by;
    const op = this.random.pick(['|', '|', '|', '^', '+']);
    const halves = [['<<', x, num(by)], ['>>>', x, num(back)]]; // prettier-ignore
    return this.word(this.both(op, ...halves));
  }
  // By a distance from a list
  turnBy(f, by) {
    const [x, n] = [this.keep(this.word(f)), this.keep(by)];
    return this.word(this.both('|', ['<<', x, n], ['>>>', x, ['-', num(32), n]]));
  }
  times(f, n) {
    const by = this.own(n);
    const half = by & 0xffff;
    const x = this.keep(this.word(f));
    const math = ['global', 'Math'];
    const c = this.written(by);
    return this.of(
      () => this.both('imul', x, c),
      () => this.both('imul', x, c),
      () => ['invoke', ['cell', math, num('imul')], math, ...this.both('', x, c).slice(1)],
      () => ['call', 'imul', math, x, c],
      () => {
        const high = ['<<', ['&', this.both('*', ['>>>', x, num(16)], num(by)), num(0xffff)], num(16)];
        return this.word(this.both('+', this.both('*', ['&', x, num(0xffff)], num(by)), high));
      },
      () => {
        // As the library for old browsers does it
        const [high, low] = [
          ['>>>', x, num(16)],
          ['&', x, num(0xffff)],
        ];
        const [above, below] = [
          ['>>>', c, num(16)],
          ['&', c, num(0xffff)],
        ];
        const middle = this.both('+', ['*', high, below], ['*', low, above]);
        return this.word(['+', ['*', low, below], ['>>>', ['<<', middle, num(16)], num(0)]]);
      },
      () => {
        if (by !== 0x1000193) return this.both('imul', x, c);
        const shifts = [1, 4, 7, 8, 24].map((k) => ['<<', x, num(k)]);
        return this.of(
          () => this.word(shifts.reduce((a, b) => ['+', a, b], x)),
          () => this.word(this.both('+', ['*', x, num(half)], ['<<', x, num(24)])),
        );
      },
    );
  }
  letter(text, i) {
    return this.of(
      () => ['invoke', ['cell', text, num('charCodeAt')], text, i],
      () => ['call', 'charCodeAt', text, i],
      () => ['char', text, i],
    );
  }
  entry(list, i) {
    return ['cell', v(list), i];
  }
}

// ---- The algorithms. Each writes itself with `w`, takes what is in `given`, and says in `results` where it ended.

const START = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
const mixed = {
  choose: (w, x, y, z) =>
    w.of(
      () => w.both('|', ['&', x, y], ['&', w.not(x), z]),
      () => w.both('^', ['&', x, y], ['&', w.not(x), z]),
      () => w.xor(z, ['&', x, w.xor(y, z)]),
    ),
  parity: (w, x, y, z) => w.xor(x, y, z),
  most: (w, x, y, z) =>
    w.of(
      () => ['|', ['|', ['&', x, y], ['&', x, z]], ['&', y, z]],
      () => w.xor(['&', x, y], ['&', x, z], ['&', y, z]),
      () => ['|', ['&', x, y], ['&', z, ['|', x, y]]],
    ),
  orNot: (w, x, y, z) => w.xor(w.both('|', x, w.not(y)), z),
  other: (w, x, y, z) => mixed.choose(w, z, x, y),
  last: (w, x, y, z) => w.xor(y, w.both('|', x, w.not(z))),
  first: (w, x, y, z) => w.xor(x, w.both('|', y, w.not(z))),
};
const states = (w, letters) => [...letters].map((x) => w.state(x));
const begin = (w, all, start) =>
  all.forEach((x, n) => {
    w.put(x, w.number(start[n]));
    if (w.style.isSplit) w.put(v(`first${n}`), x);
  });
// All moves at once, or one after the other through a helper
const move = (w, all, next) => {
  const isMoved = (f, n) => n > 0 && all.some((x) => str(x) === str(f));
  const kept = next.map((f, n) => (isMoved(f, n) ? null : w.put(v(`k${w.ids.kept++}`), f)));
  for (let n = all.length - 1; n >= 0; n--) w.store(all[n], kept[n] ?? next[n]);
};
// The first numbers are added again. A function of its own gets them from the one that begins.
const finish = (w, all, start) =>
  all.map((x, n) => w.put(v(`end${n}`), w.style.isSplit ? w.add(x, v(`first${n}`)) : w.addNumber(x, start[n])));

const letterHash = (isMixedFirst) => (w) => {
  const h = w.state('h');
  w.put(h, w.number(0x811c9dc5));
  w.loop(w.length, (i) => {
    const c = w.letter(v('s'), i);
    if (isMixedFirst) {
      w.put(h, w.xor(h, c));
      w.put(h, w.times(h, 0x1000193));
    } else {
      w.put(h, w.times(h, 0x1000193));
      w.put(h, w.xor(h, c));
    }
  });
  return [w.put(v('end'), ['>>>', h, num(0)])];
};
const finalMix = (w, h) => {
  const step = (n) => w.put(h, w.xor(h, w.right(h, n)));
  step(16);
  w.put(h, w.times(h, 0x85ebca6b));
  step(13);
  w.put(h, w.times(h, 0xc2b2ae35));
  step(16);
};
const murmur3 = (w) => {
  const [h, k] = states(w, 'hk');
  w.put(h, w.entry('start', num(0)));
  // Some take each letter for a word, others four of them, and the last word may be mixed in without a round.
  const words = w.style.isByWord ? 3 : w.length;
  const add = (word) => {
    w.put(k, word);
    w.put(k, w.times(k, 0xcc9e2d51));
    w.put(k, w.turn(k, 15));
    w.put(k, w.times(k, 0x1b873593));
    w.put(h, w.xor(h, k));
  };
  w.loop(words, (i) => {
    add(w.style.isByWord ? w.entry('m', i) : w.letter(v('s'), i));
    w.put(h, w.turn(h, 13));
    w.put(h, w.addNumber(w.times(h, 5), 0xe6546b64));
  });
  const rest = w.style.isByWord ? w.random.below(4) : 0;
  if (rest) add(['>>>', w.entry('m', num(9)), num(32 - rest * 8)]);
  w.put(h, w.xor(h, num(w.style.isByWord ? words * 4 + rest : words)));
  if (w.random.below(3) === 0) w = w.other();
  finalMix(w, h);
  return [h];
};
const crc = (poly) => (w) => {
  const c = w.state('c');
  const way = w.random.below(3);
  w.put(c, w.number(ALL));
  w.loop(w.length, (i) => {
    w.put(c, w.xor(c, ['&', w.letter(v('s'), i), num(255)]));
    w.loop(8, () => {
      const odd = ['&', c, num(1)];
      if (way === 0) w.put(c, ['?', odd, w.xor(['>>>', c, num(1)], w.number(poly)), ['>>>', c, num(1)]]);
      if (way === 1) w.put(c, w.xor(['>>>', c, num(1)], w.both('&', w.number(poly), ['neg', odd])));
      if (way === 2) {
        const bit = w.put(v('bit'), odd);
        w.put(c, ['>>>', c, num(1)]);
        if (w.style.isUnrolled) w.put(c, ['?', bit, w.xor(c, w.number(poly)), c]);
        else w.when(bit, () => w.put(c, w.xor(c, w.number(poly))));
      }
    });
  });
  return [w.put(v('end'), ['>>>', w.not(c), num(0)])];
};
const DELTA = 0x9e3779b9;
const tea = (w) => {
  const [a, b, sum] = [...states(w, 'ab'), w.state('sum')];
  const key = (n) => w.entry('key', num(n));
  const half = (x, n) => w.xor(w.add(w.left(x, 4), key(n)), w.add(x, sum), w.add(w.right(x, 5), key(n + 1)));
  w.put(a, w.entry('text', num(0)));
  w.put(b, w.entry('text', num(1)));
  w.put(sum, num(0));
  w.loop(w.rounds(32), () => {
    w.put(sum, w.addNumber(sum, DELTA));
    w.put(a, w.add(a, half(b, 0)));
    w.put(b, w.add(b, half(a, 2)));
  });
  return [a, b];
};
const xtea = (w) => {
  const [a, b, sum] = [...states(w, 'ab'), w.state('sum')];
  const half = (x, at) => {
    const k = w.keep(w.entry('key', w.keep(at)));
    return w.xor(w.add(w.xor(w.left(x, 4), w.right(x, 5)), x), w.add(sum, k));
  };
  w.put(a, w.entry('text', num(0)));
  w.put(b, w.entry('text', num(1)));
  w.put(sum, num(0));
  w.loop(w.rounds(32), () => {
    w.put(a, w.add(a, half(b, ['&', sum, num(3)])));
    w.put(sum, w.addNumber(sum, DELTA));
    w.put(b, w.add(b, half(a, ['&', w.right(sum, 11), num(3)])));
  });
  return [a, b];
};
/** The number of a step out of a list, or written into it if the steps are written one by one */
const ofStep = (w, name, i, n) => {
  if (n === undefined || w.style.isListed) return w.entry(name, i);
  return w.number(w.lists[name][n]);
};
// Rounds of 16 steps: `round(k)` gives what a step does.
const steps = (w, rounds, each, one) =>
  range(rounds, (r) =>
    w.loop(each, (i, n) => {
      const at = n === undefined ? w.keep(['+', i, num(r * each)]) : num(r * each + n);
      one(r, at, n === undefined ? undefined : r * each + n);
    }),
  );
const turnOfStep = (w, f, i, n) =>
  n === undefined || w.style.isListed ? w.turnBy(f, w.entry('turns', i)) : w.turn(f, w.lists.turns[n]);
const wordOf = (w, i, n) => (n === undefined ? w.entry('m', w.keep(w.entry('order', i))) : w.entry('m', num(w.lists.order[n]))); // prettier-ignore

const fourWords = ({ order, turns, constants, does, isAdded }) => {
  const write = (w) => {
    const all = states(w, 'abcd');
    const [a, b, c, d] = all;
    begin(w, all, START);
    if (w.style.isSplit) w = w.other();
    steps(w, does.length, 16, (r, i, n) => {
      const more = Array.isArray(constants) ? (constants[r] ? w.number(constants[r]) : null) : ofStep(w, 'constants', i, n); // prettier-ignore
      const parts = w.random.shuffled([a, does[r](w, b, c, d), wordOf(w, i, n), ...(more ? [more] : [])]);
      const sum = w.keep(turnOfStep(w, w.add(...parts), i, n));
      move(w, all, [d, isAdded ? w.add(sum, b) : sum, b, c]);
    });
    return finish(w, all, START);
  };
  const values = Array.isArray(constants) ? {} : { constants: constants() };
  return { write, lists: { order, turns, ...values }, isBlock: true };
};
const four = (rounds) => rounds.flatMap((r) => [r, r, r, r].flat());
const MD5_TURNS = four([[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]]); // prettier-ignore
const md5 = fourWords({
  order: [0, 1, 2, 3].flatMap((r) => range(16, (n) => [n, 5 * n + 1, 3 * n + 5, 7 * n][r] % 16)),
  turns: MD5_TURNS,
  constants: () => valuesOf(tableNamed('MD5')),
  does: [mixed.choose, mixed.other, mixed.parity, mixed.last],
  isAdded: true,
});
const md4 = fourWords({
  order: [
    ...range(16, (n) => n),
    ...range(16, (n) => (n % 4) * 4 + (n >> 2)),
    ...[0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15],
  ],
  turns: four([[3, 7, 11, 19], [3, 5, 9, 13], [3, 9, 11, 15]]), // prettier-ignore
  constants: [0, 0x5a827999, 0x6ed9eba1],
  does: [mixed.choose, mixed.most, mixed.parity],
});
const grow = (w, count, next) => {
  w.loop(16, (i) => w.put(w.entry('w', i), w.word(w.entry('m', i))));
  w.loop(count - 16, (k, n) => {
    const i = n === undefined ? w.keep(['+', k, num(16)]) : num(n + 16);
    const back = (by) => w.entry('w', n === undefined ? w.keep(['-', i, num(by)]) : num(n + 16 - by));
    w.put(w.entry('w', i), next(back));
  });
};
const sha1 = {
  isBlock: true,
  lists: {},
  write(w) {
    grow(w, 80, (back) => w.turn(w.xor(back(3), back(8), back(14), back(16)), 1));
    const all = states(w, 'abcde');
    const [a, b, c, d, e] = all;
    begin(w, all, START);
    if (w.style.isSplit) w = w.other();
    const does = [mixed.choose, mixed.parity, mixed.most, mixed.parity];
    steps(w, 4, 20, (r, i) => {
      const more = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6][r];
      const parts = [w.turn(a, 5), does[r](w, b, c, d), e, w.entry('w', i)];
      const sum = w.addNumber(
        w.random.shuffled(parts).reduce((x, y) => ['+', x, y]),
        more,
      );
      move(w, all, [w.keep(sum), a, w.turn(b, 30), c, d]);
    });
    return finish(w, all, START);
  },
};
const SHA2 = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const sha256 = {
  isBlock: true,
  get lists() {
    return { constants: valuesOf(tableNamed('SHA-256')) };
  },
  write(w) {
    const back = (x, ...by) => by.map((n) => w.turn(x, 32 - n));
    grow(w, 64, (of) => {
      const [p, q] = [w.keep(of(15)), w.keep(of(2))];
      const parts = [w.xor(...back(p, 7, 18), w.right(p, 3)), of(7), w.xor(...back(q, 17, 19), w.right(q, 10)), of(16)];
      return w.add(...parts);
    });
    const all = states(w, 'abcdefgh');
    const [a, b, c, d, e, f, g, h] = all;
    begin(w, all, SHA2);
    if (w.style.isSplit) w = w.other();
    steps(w, 1, 64, (_, i, n) => {
      const parts = [h, w.xor(...back(e, 6, 11, 25)), mixed.choose(w, e, f, g), ofStep(w, 'constants', i, n), w.entry('w', i)]; // prettier-ignore
      const s = w.keep(w.add(...parts));
      const t = w.keep(w.add(w.xor(...back(a, 2, 13, 22)), mixed.most(w, a, b, c)));
      move(w, all, [w.add(s, t), a, b, c, w.add(d, s), e, f, g]);
    });
    return finish(w, all, SHA2);
  },
};
const PERMUTED = [7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8];
const BY_WORD = [
  [11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8],
  [12, 13, 11, 15, 6, 9, 9, 7, 12, 15, 11, 13, 7, 8, 7, 7],
  [13, 15, 14, 11, 7, 7, 6, 8, 13, 14, 13, 12, 5, 5, 6, 9],
  [14, 11, 12, 14, 8, 6, 5, 5, 15, 12, 15, 14, 9, 9, 8, 6],
  [15, 12, 13, 13, 9, 5, 8, 6, 14, 11, 12, 11, 8, 6, 5, 5],
];
const ripemd = (rounds) => {
  const orders = [(n) => n, (n) => (9 * n + 5) % 16].map((first) => {
    const all = [range(16, first)];
    while (all.length < rounds) all.push(all.at(-1).map((n) => PERMUTED[n]));
    return all.flat();
  });
  const order = orders.flat();
  const turns = orders.flatMap((list) => list.map((n, k) => BY_WORD[k >> 4][n]));
  const numbers = [
    [0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xa953fd4e].slice(0, rounds),
    [0x50a28be6, 0x5c4dd124, 0x6d703ef3, ...(rounds === 5 ? [0x7a6d76e9] : []), 0],
  ];
  const does = [mixed.parity, mixed.choose, mixed.orNot, mixed.other, mixed.first].slice(0, rounds);
  const start = START.slice(0, rounds);
  const write = (w) => {
    const sides = ['abcde', 'pqrst'].map((letters, k) => {
      const all = states(w, letters.slice(0, rounds));
      const [a, b, c, d, e] = all;
      begin(w, all, start);
      steps(w, rounds, 16, (r, i, n) => {
        const at = k * rounds * 16;
        const place = n === undefined ? w.keep(['+', i, num(at)]) : num(at + n);
        const more = numbers[k][r];
        const f = (k ? does.toReversed() : does)[r](w, b, c, d);
        const m = wordOf(w, place, n === undefined ? n : at + n);
        const parts = w.random.shuffled([a, f, m, ...(more ? [w.number(more)] : [])]);
        const sum = w.keep(turnOfStep(w, w.add(...parts), place, n === undefined ? n : at + n));
        if (rounds === 5) move(w, all, [e, w.add(sum, e), b, w.turn(c, 10), d]);
        else move(w, all, [d, sum, b, c]);
      });
      return all;
    });
    return start.map((_, k) => {
      const [x, y] = sides.map((all, side) => all[(k + side + 2) % rounds]);
      return w.put(v(`end${k}`), w.addNumber(w.add(x, y), start[(k + 1) % rounds]));
    });
  };
  return { write, lists: { order, turns }, isBlock: true };
};

// Without a copy to compare with: only what stands in them is looked at.
const straight = (write) => ({ write, isShape: true });
const shapes = {
  MurmurHash2: straight((w) => {
    const [h, k] = states(w, 'hk');
    w.put(k, w.times(k, 0x5bd1e995));
    w.put(k, w.xor(k, ['>>>', k, num(24)]));
    w.put(h, w.xor(w.times(h, 0x5bd1e995), w.times(k, 0x5bd1e995)));
    w.put(h, w.xor(h, ['>>>', h, num(13)]));
    w.put(h, w.xor(w.times(h, 0x5bd1e995), ['>>>', h, num(15)]));
    return [h];
  }),
  xxHash32: straight((w) => {
    const [h, k] = states(w, 'hk');
    w.put(h, w.addNumber(h, 0x165667b1));
    w.put(h, w.add(h, w.times(k, 0xc2b2ae3d)));
    w.put(h, w.times(w.turn(h, 17), 0x27d4eb2f));
    w.put(h, w.add(h, w.times(k, 0x165667b1)));
    w.put(h, w.times(w.turn(h, 11), 0x9e3779b1));
    w.put(h, w.times(w.xor(h, ['>>>', h, num(15)]), 0x85ebca77));
    w.put(h, w.times(w.xor(h, ['>>>', h, num(13)]), 0xc2b2ae3d));
    return [h];
  }),
  cyrb53: straight((w) => {
    const [h, k, c] = states(w, 'hkc');
    w.put(h, w.xor(w.number(0xdeadbeef), c));
    w.put(k, w.xor(w.number(0x41c6ce57), c));
    w.put(h, w.times(w.xor(h, c), 0x9e3779b1));
    w.put(k, w.times(w.xor(k, c), 0x5f356495));
    w.put(h, w.times(w.xor(h, ['>>>', h, num(16)]), 0x85ebca6b));
    w.put(k, w.times(w.xor(k, ['>>>', k, num(13)]), 0xc2b2ae35));
    return [h, k];
  }),
  mulberry32: straight((w) => {
    const [h, k] = states(w, 'hk');
    w.put(h, w.addNumber(h, 0x6d2b79f5));
    w.put(k, ['imul', w.xor(h, ['>>>', h, num(15)]), ['|', num(1), h]]);
    w.put(k, w.xor(k, w.add(k, ['imul', w.xor(k, ['>>>', k, num(7)]), ['|', num(61), k]])));
    return [w.put(v('end'), w.xor(k, ['>>>', k, num(14)]))];
  }),
  'Mersenne Twister': straight((w) => {
    const [h] = states(w, 'h');
    w.put(h, w.xor(['>>>', h, num(1)], w.number(0x9908b0df)));
    w.put(h, w.xor(h, ['>>>', h, num(11)]));
    w.put(h, w.xor(h, w.both('&', ['<<', h, num(7)], w.number(0x9d2c5680))));
    w.put(h, w.xor(h, w.both('&', ['<<', h, num(15)], w.number(0xefc60000))));
    return [w.put(v('end'), w.xor(h, ['>>>', h, num(18)]))];
  }),
  'ChaCha or Salsa20': straight((w) => {
    const all = states(w, 'abcd');
    begin(w, all, [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
    const [a, b, c] = all;
    for (const n of [16, 12, 8, 7]) {
      w.put(a, w.add(a, b));
      w.put(c, w.turn(w.xor(c, a), n));
    }
    return all;
  }),
  'Adler-32': straight((w) => {
    const [a, b] = states(w, 'ab');
    w.put(a, ['%', ['+', a, w.letter(v('s'), num(0))], num(65521)]);
    w.put(b, ['%', ['+', a, b], num(65521)]);
    return [w.put(v('end'), w.word(w.both('|', ['<<', b, num(16)], a)))];
  }),
  djb2: straight((w) => {
    const h = w.state('h');
    w.put(h, num(5381));
    const five = w.of(() => ['+', ['<<', h, num(5)], h], () => ['*', h, num(33)]); // prettier-ignore
    return [w.put(h, w.add(five, w.letter(v('s'), num(0))))];
  }),
  'a linear congruential generator': straight((w) => {
    const h = w.state('h');
    const [by, more] = w.random.pick([[1103515245, 12345], [1664525, 1013904223]]); // prettier-ignore
    return [w.put(h, w.addNumber(w.times(h, by), more))];
  }),
  xorshift32: straight((w) => {
    const h = w.state('h');
    w.put(h, w.xor(h, ['<<', h, num(13)]));
    w.put(h, w.xor(h, ['>>>', h, num(17)]));
    return [w.put(h, w.xor(h, ['<<', h, num(5)]))];
  }),
  XXTEA: straight((w) => {
    const [z, y, sum] = [...states(w, 'zy'), w.state('sum')];
    w.put(sum, w.addNumber(sum, DELTA));
    const at = w.keep(['&', ['^', num(2), ['&', ['>>>', sum, num(2)], num(3)]], num(3)]);
    const left = w.add(w.xor(['>>>', z, num(5)], ['<<', y, num(2)]), w.xor(['>>>', y, num(3)], ['<<', z, num(4)]));
    return [w.put(z, w.add(z, w.xor(left, w.add(w.xor(sum, y), w.xor(w.entry('key', at), z)))))];
  }),
};
const alone = (write, more) => ({ write, ...more });
export const ALGORITHMS = {
  'FNV-1a, 32 bit': alone(letterHash(true)),
  'FNV-1, 32 bit': alone(letterHash(false)),
  'MurmurHash3, 32 bit': alone(murmur3),
  'MurmurHash3, final mix': alone((w) => {
    const h = w.state('h');
    w.put(h, w.word(w.entry('m', num(1))));
    finalMix(w, h);
    return [h];
  }),
  'CRC-32, polynomial 0xedb88320': alone(crc(0xedb88320)),
  'CRC-32C, polynomial 0x82f63b78': alone(crc(0x82f63b78)),
  TEA: alone(tea),
  XTEA: alone(xtea),
  MD4: md4,
  MD5: md5,
  'SHA-1': sha1,
  'SHA-256': sha256,
  'RIPEMD-160': ripemd(5),
  'RIPEMD-128': ripemd(4),
  ...shapes,
};

// ---- Runs

const CALCULATE = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '%': (a, b) => a % b, '&': (a, b) => a & b,
  '|': (a, b) => a | b, '^': (a, b) => a ^ b, '<<': (a, b) => a << b, '>>>': (a, b) => a >>> b, '<': (a, b) => a < b,
  imul: Math.imul, not: (a) => ~a, neg: (a) => -a, number: Number,
}; // prettier-ignore
/** Runs functions one after the other and gives what each of them calculated, as numbersOf() of the source does. */
function runOf(functions, lists, text) {
  const places = new Map([[str(v('s')), text]]);
  for (const [name, list] of Object.entries(lists))
    for (const [n, x] of list.entries()) places.set(str(['cell', v(name), num(n)]), x);
  let left = LONGEST;
  const runs = functions.map(({ blocks }) => {
    const [values, lines] = [new Set(), new Map()];
    const note = (x, pc) => {
      if (!Number.isInteger(x)) return x;
      values.add(u32(x));
      if (pc === undefined) return x;
      if (!lines.has(pc)) lines.set(pc, []);
      lines.get(pc).push([u32(x)]);
      return x;
    };
    // `pcs`: the instructions that a formula was made of. The last one is that of the statement.
    const evaluate = (f, pc, pcs) => {
      const inner = (g) => evaluate(g, pcs.get(g), pcs);
      if (f[0] === 'num') return f[1];
      if (f[0] === '?') return note(inner(f[1]) ? inner(f[2]) : inner(f[3]), pc);
      if (f[0] === 'var') return places.get(str(f));
      if (f[0] === 'cell') return note(places.get(str(['cell', f[1], num(inner(f[2]))])));
      if (f[0] === 'char') return note(text.charCodeAt(inner(f[2])), pc);
      if (f[0] === 'invoke' || f[0] === 'call') {
        const given = f.slice(3).map(inner);
        return note(given.length === 2 ? Math.imul(...given) : text.charCodeAt(given[0]), pc);
      }
      return note(CALCULATE[f[0]](...f.slice(1).map(inner)), pc);
    };
    const all = new Map(blocks.map((b) => [b.id, b]));
    for (const b of blocks) for (const s of b.body) s.inside ??= addressesOf(s);
    for (let b = blocks[0]; b;) {
      for (const s of b.body) {
        if (left-- < 0) throw TOO_LONG;
        const x = evaluate(s.f, s.pc, s.inside);
        const to = s.to[0] === 'cell' ? ['cell', s.to[1], num(evaluate(s.to[2], undefined, s.inside))] : s.to;
        places.set(str(to), s.f[0] === 'num' || s.f[0] === 'var' || s.f[0] === 'cell' ? note(x, s.pc) : x);
      }
      const { end } = b;
      const go = end.test ? (evaluate(end.test, undefined, new Map()) ? end.yes : end.no) : end;
      b = all.get(go.go);
    }
    return { values, lines };
  });
  return { runs, at: (place) => places.get(str(place)) };
}
// Each calculation in a statement was an instruction of its own.
function addressesOf({ f, pc }) {
  const out = new Map();
  const go = (g) => {
    for (const x of g.slice(1)) {
      if (!isFormula(x)) continue;
      out.set(x, pc + (out.size + 1) / 1000);
      go(x);
    }
  };
  go(f);
  return out;
}

const TEXTS = ['hello world', 'c1 \u00e9 and more', 'abcdefghijk'];
const NOISE = [0xdeadbeef, 0x12345678, 65535, 3, 11, 24, 0x5a82799a, 5381, 16, 13];
// Other things that a function does
const noises = {
  number: (w, to, x) => w.put(to, [w.random.pick(['+', '^', '*', '&']), x, num(w.random.pick(NOISE))]),
  turned: (w, to, x) => w.put(to, w.turned(x, w.random.pick([8, 16, 24, 3, 1 + w.random.below(31)]))),
  shifted: (w, to, x) => w.put(to, [w.random.pick(['<<', '>>>']), x, w.entry('m', num(5))]),
  // A loop that forgets one register in each round, so that src/held-values.js gives up. Then a number that is a text
  // is not known.
  restless(w) {
    if (w.style.hasTexts) return;
    const all = range(26, (n) => v(`moved${n}`));
    all.forEach((x, n) => w.put(x, num(n < 25 ? 6 : 7)));
    w.loop(2, () => all.slice(1).forEach((x, n) => w.put(all[n], x)));
  },
};
/**
 * `{ name, functions, initial, isChanged, isSame, isMixed, inputs, result }`: whether one number is another one, if it
 * gives the same nevertheless, whether the recording has a second run and only that one the other number, what it
 * calculated with and to what, as numbers without a sign.
 */
export function programOf(seed, wanted = null, isRecorded = true) {
  const random = randomFrom(seed);
  const { below, pick } = random;
  const name = wanted ?? pick(Object.keys(ALGORITHMS));
  const { write, lists = {}, isBlock, isShape } = ALGORITHMS[name];
  const style = {
    isList: below(2) > 0,
    registers: 2 + below(5) * 3,
    apart: pick(['none', 'some', 'all']),
    isUnrolled: isShape || below(isBlock ? 4 : 3) === 0,
    isListed: below(2) > 0,
    isSplit: below(4) === 0,
    hasTexts: below(4) === 0,
    isNegative: below(3) === 0,
    isByWord: below(3) === 0,
  };
  const text = pick(TEXTS);
  // Some bits, or one byte
  const flip = 1 + below(30);
  const bits = below(3)
    ? range(below(6), () => below(32))
    : range(8, (n) => n + 8 * (flip >> 3)).filter(() => below(2));
  const mask = u32(bits.reduce((all, n) => all | (1 << n), 1 << flip));
  const by = (n) => (n < 32 ? 1 + ((n + (flip % 30)) % 31) : u32(n ^ mask));
  const some = (count) => range(count, () => random.next());
  const inputs = { m: some(16), key: below(4) ? some(4) : [0, 0, 0, 9], text: some(2), start: [7], ...lists };
  const make = (change, given, letters) => {
    const again = randomFrom(seed + 1);
    const ids = { block: 0, pc: 1, kept: 0, numbers: 0 };
    const writers = [];
    const another = () => {
      const w = new Writer(again, style, change && { ...change }, ids);
      Object.assign(w, { lists, length: text.length, other: another, places: writers[0]?.places });
      if (writers.length) w.change = writers[0].change;
      for (let n = again.below(3); n > 0; n--)
        again.pick(Object.values(noises))(w, v(`noise${n}`), w.entry('m', num(n)));
      writers.push(w);
      return w;
    };
    const results = write(another());
    const functions = writers.map(({ blocks }, n) => ({ name: `f${n}`, blocks }));
    const { runs, at: valueAt } = runOf(functions, given, letters);
    const isChanged = Boolean(writers[0].change?.isDone);
    return {
      functions,
      runs,
      isChanged,
      numbers: ids.numbers,
      result: results.map((place) => u32(valueAt(place))).join(),
    };
  };
  const plain = make(null, inputs, text);
  const change = below(2) ? { left: below(plain.numbers), by } : null;
  const isTwice = below(4) === 0;
  let made = change && !isTwice ? make(change, inputs, text) : plain;
  let { result } = made;
  let isSame = result === plain.result;
  if (isTwice) {
    const others = {
      ...inputs,
      m: some(16),
      text: some(2),
      key: below(2) ? some(4) : inputs.key,
      start: [below(2) ? 7 : 8],
    };
    const letters = range(text.length, () => String.fromCharCode(97 + below(26))).join('');
    const [right, second] = [null, change].map((how) => make(how, others, letters));
    isSame = right.result === second.result;
    result = plain.result;
    if (isAlike(plain, second))
      made = { ...second, functions: plain.functions, runs: bothRuns(plain.runs, second.runs) };
  }
  const cells = new Map();
  if (style.isListed || !style.isUnrolled || below(3) === 0)
    for (const [id, list] of Object.values(lists).entries())
      for (const [n, x] of list.entries()) cells.set(`${id + 5}.${n}`, below(2) ? x : x | 0);
  const hasRun = isRecorded && !isShape && below(12) > 0;
  return {
    name,
    style,
    isShape: Boolean(isShape),
    hasRun,
    isChanged: made.isChanged,
    isSame,
    isMixed: made.functions !== plain.functions ? false : made !== plain,
    inputs: { ...inputs, s: text },
    result,
    functions: made.functions.map((f, n) => ({
      ...f,
      run: hasRun ? made.runs[n] : null,
      numbers: hasRun ? () => made.runs[n] : undefined,
    })),
    initial: { cells },
  };
}
// Whether two programs are the same but for their numbers, so that both can be runs of one that chooses these
const shapeOf = ({ functions }) =>
  str(functions.map(({ blocks }) => blocks.map(({ body }) => body.map(({ to, f, pc }) => [to, pc, operators(f)]))));
const operators = (f) => (f[0] === 'num' ? 0 : f.map((x) => (isFormula(x) ? operators(x) : x)));
const isAlike = (a, b) => shapeOf(a) === shapeOf(b);
const bothRuns = (first, second) =>
  first.map(({ values, lines }, n) => {
    const all = new Map([...lines].map(([pc, times]) => [pc, [...times]]));
    for (const [pc, times] of second[n].lines) all.set(pc, [...(all.get(pc) ?? []), ...times]);
    return { values: new Set([...values, ...second[n].values]), lines: all };
  });

/** The programs of `count` seeds that come to an end, with their seed */
export function* programsOf(seed, count, wanted, isRecorded) {
  for (let n = seed; n < seed + count; n++) {
    let program;
    try {
      program = programOf(n, wanted, isRecorded);
    } catch (error) {
      if (error !== TOO_LONG) throw error;
      continue; // A changed loop may never end
    }
    yield { seed: n, ...program };
  }
}
