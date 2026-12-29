// Whether a recorded run calculated what a known algorithm calculates. Constants, turns and orders that merely occur
// in the code say little about where they are used. Here the algorithm is carried out as its standard says, on the
// numbers of the recording, and every word it gives on the way has to be among the recorded ones. A single other
// constant, turn, order or number of rounds gives other words from that step on.
import { tableNamed, valuesOf } from './algorithm-list.js';

const u32 = (n) => n >>> 0;
const turn = (x, n) => u32((x << n) | (x >>> (32 - n)));
const LONGEST = 200000; // Tries for one algorithm
const MOST = 5e6; // Numbers that are looked at for the beginning of a cipher
const MOST_ROUNDS = 2000;

/**
 * Goes from step to step: `next(step, state)` gives all states that can follow, each with the words that must have been
 * recorded already checked. Gives the state after `steps`, or null.
 */
function follow(first, steps, next) {
  let left = LONGEST;
  const go = (n, state) => {
    if (n === steps) return state;
    for (const after of next(n, state)) {
      if (left-- < 0) return null;
      const end = go(n + 1, after);
      if (end) return end;
    }
    return null;
  };
  return go(0, first);
}

// ---- Hashes over blocks of 16 words. The words are unknown: any recorded number can be one, if the step it is used in
// gives another recorded number.

const START = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
const both = (x, y, z) => (x & y) | (~x & z);
const parity = (x, y, z) => x ^ y ^ z;
const most = (x, y, z) => (x & y) | (x & z) | (y & z);
const orNot = (x, y, z) => (x | ~y) ^ z;
const other = (x, y, z) => both(z, x, y);
const repeated = (rounds) => rounds.flatMap((r) => [r, r, r, r].flat());
const range = (n, f) => Array.from({ length: n }, (_, k) => f(k));

/** The states after a step that uses one word of the block: `apply(state, word)`, and whether all it made is known. */
function* withWord(values, { state, words }, at, { apply, made }) {
  const candidates = words[at] === undefined ? values : [words[at]];
  for (const word of candidates) {
    const after = apply(state, word);
    if (made(after).every((x) => values.has(x))) yield { state: after, words: words.with(at, word) };
  }
}
const empty = () => Array(16).fill(undefined);
const hasSums = (values, state, start) => state.every((x, n) => values.has(u32(x + start[n])));

/** MD4 and MD5: steps that change one of four words and pass them on. */
function fourWords(values, { orders, turns, functions, constants, isAdded }) {
  const start = START.slice(0, 4);
  const end = follow({ state: start, words: empty() }, orders.length, (n, now) =>
    withWord(values, now, orders[n], {
      apply: ([a, b, c, d], word) => {
        const round = Math.floor(n / 16);
        const sum = turn(u32(a + functions[round](b, c, d) + word + constants(n)), turns[n]);
        return [d, isAdded ? u32(sum + b) : sum, b, c];
      },
      made: (after) => [after[1]],
    }),
  );
  return end && hasSums(values, end.state, start) ? `a block of ${orders.length} steps` : null;
}
const MD5 = {
  orders: [
    ...range(16, (n) => n),
    ...range(16, (n) => (5 * n + 1) % 16),
    ...range(16, (n) => (3 * n + 5) % 16),
    ...range(16, (n) => (7 * n) % 16),
  ],
  turns: repeated([[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]]), // prettier-ignore
  functions: [both, other, parity, (x, y, z) => y ^ (x | ~z)],
  constants: (n) => valuesOf(tableNamed('MD5'))[n],
  isAdded: true,
};
const MD4 = {
  orders: [
    ...range(16, (n) => n),
    ...range(16, (n) => (n % 4) * 4 + (n >> 2)),
    ...[0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15],
  ],
  turns: repeated([[3, 7, 11, 19], [3, 5, 9, 13], [3, 9, 11, 15]]), // prettier-ignore
  functions: [both, most, parity],
  constants: (n) => [0, 0x5a827999, 0x6ed9eba1][Math.floor(n / 16)],
  isAdded: false,
};

/** SHA-1 and SHA-256: the block grows into a list of words, which have to be recorded as well. */
function grown(values, { start, steps, wordAt, apply, made }) {
  const end = follow({ state: start, words: [] }, steps, function* next(n, { state, words }) {
    const candidates = n < 16 ? values : [wordAt(words, n)];
    for (const word of candidates) {
      if (n >= 16 && !values.has(word)) return;
      const after = apply(state, word, n);
      if (made(after).every((x) => values.has(x))) yield { state: after, words: [...words, word] };
    }
  });
  return end && hasSums(values, end.state, start) ? `a block of ${steps} steps` : null;
}
const SHA1 = {
  start: START,
  steps: 80,
  wordAt: (w, n) => turn(w[n - 3] ^ w[n - 8] ^ w[n - 14] ^ w[n - 16], 1),
  apply: ([a, b, c, d, e], word, n) => {
    const round = Math.floor(n / 20);
    const mixed = [both, parity, most, parity][round](b, c, d);
    const constant = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6][round];
    return [u32(turn(a, 5) + mixed + e + constant + word), a, turn(b, 30), c, d];
  },
  made: ([a]) => [a],
};
const back = (x, ...by) => by.reduce((all, n) => all ^ turn(x, 32 - n), 0);
const SHA256 = {
  start: [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19],
  steps: 64,
  wordAt: (w, n) => {
    const [p, q] = [w[n - 15], w[n - 2]];
    return u32((back(p, 7, 18) ^ (p >>> 3)) + w[n - 7] + (back(q, 17, 19) ^ (q >>> 10)) + w[n - 16]);
  },
  apply: ([a, b, c, d, e, f, g, h], word, n) => {
    const s = u32(h + back(e, 6, 11, 25) + both(e, f, g) + valuesOf(tableNamed('SHA-256'))[n] + word);
    return [u32(s + back(a, 2, 13, 22) + most(a, b, c)), a, b, c, u32(d + s), e, f, g];
  },
  made: ([a, , , , e]) => [a, e],
};

// RIPEMD: two lines of steps over the same words. The first one finds the words, the second one has to agree.
const PERMUTED = [7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8];
const nextOrder = (order) => order.map((n) => PERMUTED[n]);
const orderOf = (first, rounds) => {
  const all = [first];
  while (all.length < rounds) all.push(nextOrder(all.at(-1)));
  return all.flat();
};
const BY_WORD = [
  [11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8],
  [12, 13, 11, 15, 6, 9, 9, 7, 12, 15, 11, 13, 7, 8, 7, 7],
  [13, 15, 14, 11, 7, 7, 6, 8, 13, 14, 13, 12, 5, 5, 6, 9],
  [14, 11, 12, 14, 8, 6, 5, 5, 15, 12, 15, 14, 9, 9, 8, 6],
  [15, 12, 13, 13, 9, 5, 8, 6, 14, 11, 12, 11, 8, 6, 5, 5],
];
const LINES = [
  { first: range(16, (n) => n), functions: [parity, both, orNot, other, (x, y, z) => x ^ (y | ~z)] },
  { first: range(16, (n) => (9 * n + 5) % 16), functions: [(x, y, z) => x ^ (y | ~z), other, orNot, both, parity] },
];
function ripemd(values, { rounds, constants }) {
  const isLong = rounds === 5;
  const start = START.slice(0, isLong ? 5 : 4);
  const line = (k, words) => {
    const order = orderOf(LINES[k].first, rounds);
    // The shorter one leaves the last function out, at the end of one line and at the beginning of the other.
    const functions = k && !isLong ? LINES[1].functions.slice(1) : LINES[k].functions;
    return follow({ state: start, words }, rounds * 16, (n, now) =>
      withWord(values, now, order[n], {
        apply: (state, word) => {
          const round = Math.floor(n / 16);
          const [a, b, c, d, e] = state;
          const sum = turn(u32(a + functions[round](b, c, d) + word + constants[k][round]), BY_WORD[round][order[n]]);
          return isLong ? [e, u32(sum + e), b, turn(c, 10), d] : [d, sum, b, c];
        },
        made: (after) => [after[1]],
      }),
    );
  };
  const left = line(0, empty());
  const right = left && line(1, left.words);
  if (!right) return null;
  const size = start.length;
  const sums = range(size, (n) =>
    u32(start[(n + 1) % size] + left.state[(n + 2) % size] + right.state[(n + 3) % size]),
  );
  return sums.every((x) => values.has(x)) ? `a block of twice ${rounds * 16} steps` : null;
}
const ROUNDS = [0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc];
const PARALLEL = [0x50a28be6, 0x5c4dd124, 0x6d703ef3];
const RIPEMD160 = { rounds: 5, constants: [[...ROUNDS, 0xa953fd4e], [...PARALLEL, 0x7a6d76e9, 0]] }; // prettier-ignore
const RIPEMD128 = { rounds: 4, constants: [ROUNDS, [...PARALLEL, 0]] };

// ---- Hashes over single letters or words. How long the text is does not belong to the algorithm.

const UNITS = 0x10000; // Letters are smaller
const FEWEST = 3;
/**
 * Follows `step(h, unit)` as long as it goes. It gives { words: what it made, next: the next h, isPlain: whether
 * nothing of the algorithm shows in it }. Gives how many steps show something.
 */
function chain(values, start, step) {
  const units = [...values].filter((v) => v < UNITS);
  let longest = 0;
  let left = LONGEST;
  const seen = new Set();
  const go = (h, length) => {
    longest = Math.max(longest, length);
    for (const unit of units) {
      if (left-- < 0 || longest > 40) return;
      const { words, next, isPlain } = step(h, unit);
      if (seen.has(next) || !words.every((x) => values.has(x))) continue;
      seen.add(next);
      go(next, length + (isPlain ? 0 : 1));
    }
  };
  if (values.has(start)) go(start, 0);
  return longest;
}
const times = (a, b) => u32(Math.imul(a, b));
const said = (n) => (n >= FEWEST ? `${n > 40 ? 'more than 40' : n} letters in a row` : null);
const FNV = [0x811c9dc5, 0x1000193];
const fnv1a = (values) => {
  const step = (h, c) => ({ words: [u32(h ^ c), times(h ^ c, FNV[1])], next: times(h ^ c, FNV[1]) });
  return said(chain(values, FNV[0], step));
};
const fnv1 = (values) => {
  const step = (h, c) => ({ words: [times(h, FNV[1]), u32(times(h, FNV[1]) ^ c)], next: u32(times(h, FNV[1]) ^ c) });
  return said(chain(values, FNV[0], step));
};

/** The register of a CRC after each byte. With a table only these are made, bit by bit also the ones between. */
function crc(values, poly) {
  const ends = new Set();
  const step = (h, byte) => {
    const index = (h ^ byte) & 255;
    let c = u32(h ^ byte);
    for (let n = 0; n < 8; n++) c = u32(c & 1 ? (c >>> 1) ^ poly : c >>> 1);
    const isByte = byte < 256 && (values.has(u32(h ^ byte)) || values.has(index));
    if (isByte && values.has(c) && values.has(u32(~c))) ends.add(c);
    return { words: [isByte ? c : NaN], next: c, isPlain: index === 0 }; // The polynomial has no part in a zero
  };
  const length = chain(values, 0xffffffff, step);
  return ends.size ? said(length) : null;
}

/** The rounds have to follow each other: all but those with the first number begin with what another one gave. */
function murmur3(values) {
  const has = (...words) => words.every((x) => values.has(x));
  const mixedOf = (k) => {
    const first = times(k, 0xcc9e2d51);
    const mixed = times(turn(first, 15), 0x1b873593);
    return k && has(first, turn(first, 15), mixed) ? [mixed] : [];
  };
  const afterOf = (x) => u32(times(turn(x, 13), 5) + 0xe6546b64);
  const isRound = (x) => x && has(x, turn(x, 13), afterOf(x));
  const words = [...values].flatMap(mixedOf).slice(0, MOST_ROUNDS);
  const from = new Set();
  const given = new Set();
  let count = 0;
  for (const x of [...values].filter(isRound).slice(0, MOST_ROUNDS)) {
    for (const mixed of words) {
      if (!has(u32(x ^ mixed))) continue;
      count++;
      from.add(u32(x ^ mixed));
      // A word that is zero does not show, but its round does.
      for (let next = afterOf(x); !given.has(next); next = afterOf(next)) {
        given.add(next);
        if (!isRound(next)) break;
      }
    }
  }
  const starts = [...from].filter((h) => !given.has(h));
  if (!count || starts.length > 1) return null;
  return count > 1 ? `${count} rounds` : 'a round';
}
function finalMix(values) {
  for (const h of values) {
    const a = u32(h ^ (h >>> 16));
    const b = times(a, 0x85ebca6b);
    const c = u32(b ^ (b >>> 13));
    const d = times(c, 0xc2b2ae35);
    if (h && [a, b, c, d, u32(d ^ (d >>> 16))].every((x) => values.has(x))) return 'a whole one';
  }
  return null;
}

// ---- Ciphers over two words with a key of four

const DELTA = 0x9e3779b9;
/** All [key, sum] where a recorded number together with `x` gives another recorded one. */
const partners = (values, known, join) =>
  [...(known === undefined ? values : [known])].filter((k) => values.has(join(k)));
function* halves(values, { v, key, sum, isFirst }, { at, mix }) {
  // `v[isFirst ? 0 : 1]` grows by a mixture of the other one, the key and the sum.
  const [grows, from] = isFirst ? v : [v[1], v[0]];
  for (const [term, found] of mix(values, { from, key, sum, at })) {
    const after = u32(grows + term);
    if (!values.has(after)) continue;
    yield { v: isFirst ? [after, from] : [from, after], key: found, sum, isFirst: !isFirst };
  }
}
function* teaMix(values, { from: x, key, sum, at }) {
  const [left, right, middle] = [u32(x << 4), x >>> 5, u32(x + sum)];
  if (![left, right, middle].every((v) => values.has(v))) return;
  const rights = partners(values, key[at + 1], (k) => u32(right + k));
  for (const p of partners(values, key[at], (k) => u32(left + k))) {
    for (const q of rights) {
      const [a, b] = [u32(left + p), u32(right + q)];
      // Three words are joined, in whatever order.
      const isJoined = [a ^ middle, b ^ middle, a ^ b].some((v) => values.has(u32(v)));
      const term = u32(a ^ middle ^ b);
      if (isJoined && values.has(term)) yield [term, key.with(at, p).with(at + 1, q)];
    }
  }
}
function* xteaMix(values, { from: x, key, sum, at }) {
  const mixed = u32(((x << 4) ^ (x >>> 5)) + x);
  if (!values.has(mixed)) return;
  for (const k of partners(values, key[at], (n) => u32(sum + n))) yield [u32(mixed ^ u32(sum + k)), key.with(at, k)];
}
function cipher(values, isX) {
  const mix = isX ? xteaMix : teaMix;
  const next = (n, now) => {
    const isFirst = n % 2 === 0;
    const sum = isFirst === isX ? now.sum : u32(now.sum + DELTA);
    if (!values.has(sum)) return [];
    const place = isX ? (isFirst ? sum : sum >>> 11) & 3 : isFirst ? 0 : 2;
    const before = isX || isFirst ? { ...now, sum } : now;
    return halves(values, { ...before, isFirst }, { at: place, mix });
  };
  const begin = { key: Array(4).fill(undefined), sum: isX ? 0 : DELTA, at: 0 };
  if (!values.has(begin.sum)) return null;
  let left = MOST;
  for (const b of values) {
    if (![b << 4, b >>> 5].every((x) => values.has(u32(x)))) continue;
    for (const [term, key] of mix(values, { ...begin, from: b })) {
      left -= values.size;
      if (left < 0) return null;
      for (const a of values) {
        const after = u32(a + term);
        if (!values.has(after)) continue;
        const now = { v: [after, b], key, sum: begin.sum };
        const end = follow(now, 63, (n, state) => next(n + 1, state));
        // One round more is another cipher. Its last 32 rounds can look like whole ones when the key is zero.
        if (end) return [...next(64, end)].length ? null : '32 rounds';
      }
    }
  }
  return null;
}

/** By name: what of the algorithm was found whole among the recorded numbers, or null. */
const RUNS = {
  MD4: (values) => fourWords(values, MD4),
  MD5: (values) => fourWords(values, MD5),
  'SHA-1': (values) => grown(values, SHA1),
  'SHA-256': (values) => grown(values, SHA256),
  'RIPEMD-160': (values) => ripemd(values, RIPEMD160),
  'RIPEMD-128': (values) => ripemd(values, RIPEMD128),
  'FNV-1a, 32 bit': fnv1a,
  'FNV-1, 32 bit': fnv1,
  'MurmurHash3, 32 bit': murmur3,
  'MurmurHash3, final mix': finalMix,
  'CRC-32, polynomial 0xedb88320': (values) => crc(values, 0xedb88320),
  'CRC-32C, polynomial 0x82f63b78': (values) => crc(values, 0x82f63b78),
  TEA: (values) => cipher(values, false),
  XTEA: (values) => cipher(values, true),
};
// What stands around the calculation and is no part of it, so nothing is known about it.
const AROUND = [
  [/^(MD|SHA|RIPEMD)/, 'how a text becomes the words of a block, and what is done with the result'],
  [/^X?TEA/, 'where its words and its key come from, and what is done with the result'],
  [/^Murmur.*mix$/, 'the number it is given, and what is done with the result'],
  [/^Murmur/, 'the number it begins with, where its words come from, and what is done with the result'],
  [/^/, 'where its letters come from, and what is done with the result'],
];
const NO_RUN = 'its calculation, as there is no recorded run of it';
const NO_COPY = 'its calculation, as C1 has no copy of this one to compare with';
const NOT_WHOLE = 'its calculation: the recorded numbers are not those of a whole one';
/**
 * Compares the calculation of one algorithm. `values`: a set of all numbers of a run, as 32 bits without a sign, or
 * null without a run. Gives { compared: what was found whole, if it was, notCompared: [what is open] }.
 */
export function compareRun(name, values) {
  if (!values?.size) return { notCompared: [NO_RUN] };
  if (!RUNS[name]) return { notCompared: [NO_COPY] };
  const compared = RUNS[name](values);
  if (!compared) return { notCompared: [NOT_WHOLE] };
  return { compared, notCompared: [AROUND.find(([names]) => names.test(name))[1]] };
}
/** All numbers that were read or made in some steps of a lifted recording. */
export function numbersOf(steps) {
  const values = new Set();
  const add = (v) => Number.isInteger(v) && values.add(u32(v));
  const visit = (node) => {
    add(node.v);
    node.args?.forEach(visit);
  };
  for (const { read, stretches = [] } of steps) {
    if (read) visit(read);
    for (const { effects } of stretches) for (const { v } of effects) add(v);
  }
  return values;
}
