// Whether a recorded run calculated what a known algorithm calculates. Constants, turns and orders that merely occur
// in the code say little about where they are used. Here the algorithm is carried out as its standard says, on the
// numbers of the recording, and every word it gives on the way has to be among the recorded ones. A single other
// constant, turn, order or number of rounds gives other words from that step on.
//
// In a changed copy some rounds can still be right, by accident or because the change shows only later. So every line
// of the program that belongs to the calculation has to give a word of it each time it ran: the lines with a constant
// of the algorithm, and those that made the result of a round that fits.
import { tableNamed, valuesOf } from './algorithm-list.js';

const u32 = (n) => n >>> 0;
const turn = (x, n) => u32((x << n) | (x >>> (32 - n)));
const times = (a, b) => u32(Math.imul(a, b));
const range = (n, f) => Array.from({ length: n }, (_, k) => f(k));
const LONGEST = 200000; // Tries for one block
const MOST = 2e7; // Numbers that are looked at for one algorithm
const LARGE = 0xffff; // Smaller numbers are made for many reasons

/**
 * What a calculation makes. `words`: all of it, also in between, in whatever order its sums are written. `results`:
 * what a round ends with, by which its lines are found.
 */
class Made {
  words = new Set();
  results = new Set();
  add(...words) {
    for (const x of words) this.words.add(u32(x));
  }
  result(...words) {
    this.add(...words);
    for (const x of words) if (u32(x) > LARGE) this.results.add(u32(x));
  }
  // Everything that some of the numbers give together. Gives what all of them do.
  #together(terms, join) {
    let all = [];
    for (const x of terms) all = [...all, u32(x), ...all.map((y) => u32(join(x, y)))];
    this.add(...all);
    return all.at(-1);
  }
  sum(...terms) {
    return this.#together(terms, (x, y) => x + y);
  }
  xor(...terms) {
    return this.#together(terms, (x, y) => x ^ y);
  }
  // x * c, also by the halves of x, as programs without Math.imul multiply.
  product(x, c) {
    const [low, high] = [(x & 0xffff) * c, (x >>> 16) * c];
    this.add(low, high, high & 0xffff, high << 16, times(x, c));
  }
}
class Budget {
  constructor(left = MOST) {
    this.left = left;
  }
  // Whether that many numbers can still be looked at.
  take(n) {
    this.left -= n;
    return this.left >= 0;
  }
}

/**
 * Goes from step to step: `next(step, state)` gives all states that can follow, each with the words that must have been
 * recorded already checked. Gives every state after `steps`.
 */
function follow(first, steps, next) {
  let left = LONGEST;
  const ends = [];
  const go = (n, state) => {
    if (n === steps) return ends.push(state);
    for (const after of next(n, state)) {
      if (left-- < 0) return null;
      go(n + 1, after);
    }
    return null;
  };
  go(0, first);
  return ends;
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

/**
 * Two equal words can change places without giving anything else, so it does not show which of them a step takes.
 * `lists`: the words of each block or key. Gives { open } if that is so for all of them, { unseen } for some.
 */
function hiddenOrder(lists, whose) {
  const size = lists[0].length;
  const places = range(size, (n) => lists.map((words) => words[n]).join());
  const equal = places.filter((x) => places.indexOf(x) !== places.lastIndexOf(x)).length;
  if (new Set(places).size === 1)
    return {
      open: `its calculation: all ${size} words of ${whose} are equal, so which one a step takes does not show`,
    };
  return equal ? { unseen: `which word of ${whose} a step takes: ${equal} of ${size} are equal to another one` } : {};
}

/**
 * All blocks from the numbers of the standard on, also those that go on where another one ended. `blocksFrom(start,
 * budget)` gives { words, next: the numbers that the block after it begins with }, `replay(start, words, made)` says
 * all that a block makes.
 */
function everyBlock(values, { start, steps, constants, blocksFrom, replay }) {
  const made = new Made();
  const budget = new Budget();
  const waiting = [start];
  const seen = new Set([start.join()]);
  const blocks = [];
  for (const from of waiting) {
    made.add(...from);
    for (const { words, next } of blocksFrom(from, budget)) {
      if (!next.every((x) => values.has(x))) continue;
      blocks.push(words.slice(0, 16));
      replay(from, words, made);
      made.result(...next);
      if (!seen.has(next.join())) waiting.push(next);
      seen.add(next.join());
    }
  }
  const count = blocks.length;
  if (!count) return null;
  const compared = count === 1 ? `a block of ${steps} steps` : `${count} blocks of ${steps} steps`;
  return { compared, made, constants, unit: 'steps', ...hiddenOrder(blocks, 'the block') };
}
/** The states after a step that uses one word of the block: `apply(state, word)`, and whether all it made is known. */
function* withWord(values, { state, words }, at, { apply, made, budget }) {
  const candidates = words[at] === undefined ? values : [words[at]];
  if (!budget.take(candidates.size ?? 1)) return;
  for (const word of candidates) {
    const after = apply(state, word);
    if (made(after).every((x) => values.has(x))) yield { state: after, words: words.with(at, word) };
  }
}
const empty = () => Array(16).fill(undefined);
const added = (state, start) => state.map((x, n) => u32(x + start[n]));
const plus = (n) => `+ ${n}`;

/** MD4 and MD5: steps that change one of four words and pass them on. */
function fourWords(values, { orders, turns, functions, constants, isAdded }) {
  const step = ([a, b, c, d], word, n, made) => {
    const mixed = functions[Math.floor(n / 16)](b, c, d);
    made?.sum(a, mixed, word, constants(n));
    const sum = turn(u32(a + mixed + word + constants(n)), turns[n]);
    made?.add(sum);
    return [d, isAdded ? u32(sum + b) : sum, b, c];
  };
  return everyBlock(values, {
    start: START.slice(0, 4),
    steps: orders.length,
    constants: range(orders.length, constants).filter(Boolean).map(plus),
    blocksFrom: (start, budget) =>
      follow({ state: start, words: empty() }, orders.length, (n, now) =>
        withWord(values, now, orders[n], {
          apply: (state, word) => step(state, word, n),
          made: (after) => [after[1]],
          budget,
        }),
      ).map(({ state, words }) => ({ words, next: added(state, start) })),
    replay(start, words, made) {
      let state = start;
      for (const [n, at] of orders.entries()) {
        state = step(state, words[at], n, made);
        made.result(state[1]);
      }
    },
  });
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
function grown(values, { start, steps, constants, wordAt, apply, made: madeBy }) {
  return everyBlock(values, {
    start,
    steps,
    constants: constants.map(plus),
    blocksFrom: (from, budget) =>
      follow({ state: from, words: [] }, steps, function* next(n, { state, words }) {
        const candidates = n < 16 ? values : [wordAt(words, n)];
        if (!budget.take(candidates.size ?? 1)) return;
        for (const word of candidates) {
          if (n >= 16 && !values.has(word)) return;
          const after = apply(state, word, n);
          if (madeBy(after).every((x) => values.has(x))) yield { state: after, words: [...words, word] };
        }
      }).map(({ state, words }) => ({ words, next: added(state, from) })),
    replay(from, words, made) {
      let state = from;
      for (const [n, word] of words.entries()) {
        made.add(word);
        if (n >= 16) made.result(wordAt(words, n, made));
        state = apply(state, word, n, made);
        made.result(...madeBy(state));
      }
    },
  });
}
const OF_SHA1 = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6];
const SHA1 = {
  start: START,
  steps: 80,
  constants: OF_SHA1,
  wordAt(w, n, made) {
    const parts = [w[n - 3], w[n - 8], w[n - 14], w[n - 16]];
    made?.xor(...parts);
    return turn(parts.reduce((x, y) => x ^ y), 1); // prettier-ignore
  },
  apply([a, b, c, d, e], word, n, made) {
    const round = Math.floor(n / 20);
    const terms = [turn(a, 5), [both, parity, most, parity][round](b, c, d), e, OF_SHA1[round], word];
    made?.sum(...terms);
    made?.add(turn(b, 30));
    return [u32(terms.reduce((x, y) => x + y)), a, turn(b, 30), c, d];
  },
  made: ([a]) => [a],
};
const back = (x, ...by) => by.reduce((all, n) => all ^ turn(x, 32 - n), 0);
const SHA256 = {
  start: [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19],
  steps: 64,
  constants: valuesOf(tableNamed('SHA-256')),
  wordAt(w, n, made) {
    const [p, q] = [w[n - 15], w[n - 2]];
    const terms = [back(p, 7, 18) ^ (p >>> 3), w[n - 7], back(q, 17, 19) ^ (q >>> 10), w[n - 16]].map(u32);
    made?.sum(...terms);
    return u32(terms.reduce((x, y) => x + y));
  },
  apply([a, b, c, d, e, f, g, h], word, n, made) {
    const terms = [h, back(e, 6, 11, 25), both(e, f, g), SHA256.constants[n], word];
    const s = u32(terms.reduce((x, y) => x + y));
    const more = [back(a, 2, 13, 22), most(a, b, c)];
    made?.sum(...terms);
    made?.sum(s, ...more);
    return [u32(s + more[0] + more[1]), a, b, c, u32(d + s), e, f, g];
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
  const steps = rounds * 16;
  const orders = LINES.map(({ first }) => orderOf(first, rounds));
  const step = (k, state, word, n, made) => {
    const round = Math.floor(n / 16);
    const [a, b, c, d, e] = state;
    // The shorter one leaves the last function out, at the end of one line and at the beginning of the other.
    const mixed = LINES[k].functions[k && !isLong ? round + 1 : round](b, c, d);
    made?.sum(a, mixed, word, constants[k][round]);
    const sum = turn(u32(a + mixed + word + constants[k][round]), BY_WORD[round][orders[k][n]]);
    if (!isLong) return [d, sum, b, c];
    made?.add(sum, turn(c, 10));
    return [e, u32(sum + e), b, turn(c, 10), d];
  };
  const line = (k, begin, start, budget) =>
    follow({ ...begin, state: start }, steps, (n, now) =>
      withWord(values, now, orders[k][n], {
        apply: (state, word) => step(k, state, word, n),
        made: (after) => [after[1]],
        budget,
      }),
    );
  const start = START.slice(0, isLong ? 5 : 4);
  const size = start.length;
  // What is added up at the end: one of the start, one of each line.
  const ends = (...three) => range(size, (n) => three.map((list, k) => list[(n + k + 1) % size]));
  const found = everyBlock(values, {
    start,
    steps,
    constants: constants.flat().filter(Boolean).map(plus),
    blocksFrom: (from, budget) =>
      line(0, { words: empty() }, from, budget).flatMap((left) =>
        line(1, { words: left.words }, from, budget).map((right) => ({
          words: left.words,
          next: ends(from, left.state, right.state).map((terms) => u32(terms.reduce((x, y) => x + y))),
        })),
      ),
    replay(from, words, made) {
      const [left, right] = [0, 1].map((k) => {
        let state = from;
        for (const [n, at] of orders[k].entries()) {
          state = step(k, state, words[at], n, made);
          made.result(state[1]);
        }
        return state;
      });
      for (const terms of ends(from, left, right)) made.sum(...terms);
    },
  });
  return found && { ...found, compared: found.compared.replace(' of ', ' of twice ') };
}
const ROUNDS = [0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc];
const PARALLEL = [0x50a28be6, 0x5c4dd124, 0x6d703ef3];
const RIPEMD160 = { rounds: 5, constants: [[...ROUNDS, 0xa953fd4e], [...PARALLEL, 0x7a6d76e9, 0]] }; // prettier-ignore
const RIPEMD128 = { rounds: 4, constants: [ROUNDS, [...PARALLEL, 0]] };

// ---- Hashes over single letters or words. How long the text is does not belong to the algorithm.

const UNITS = 0x10000; // Letters are smaller
const FEWEST = 3;
/**
 * Follows `step(h, unit)` as long as it goes. It gives { words: what must be recorded, next: the next h, isPlain:
 * whether nothing of the algorithm shows in it }. `note(h, unit)` hears of every step that fits. Gives how many steps
 * in a row show something.
 */
function chain(values, start, step, note) {
  const units = [...values].filter((v) => v < UNITS);
  const budget = new Budget();
  let longest = 0;
  const seen = new Set([start]);
  const waiting = values.has(start) ? [[start, 0]] : [];
  while (waiting.length && budget.take(units.length)) {
    const [h, length] = waiting.pop();
    longest = Math.max(longest, length);
    for (const unit of units) {
      const { words, next, isPlain } = step(h, unit);
      if (!words.every((x) => values.has(x))) continue;
      note(h, unit);
      if (!seen.has(next)) waiting.push([next, length + (isPlain ? 0 : 1)]);
      seen.add(next);
    }
  }
  return longest;
}
const FNV = [0x811c9dc5, 0x1000193];
const USES_FNV = [`* ${FNV[1]}`]; // A sum of shifts counts as the product, see src/held-values.js
function fnv(values, isMixedFirst) {
  const wordsOf = (h, c) => {
    const first = isMixedFirst ? u32(h ^ c) : times(h, FNV[1]);
    return [first, isMixedFirst ? times(first, FNV[1]) : u32(first ^ c)];
  };
  const made = new Made();
  const step = (h, c) => ({ words: wordsOf(h, c), next: wordsOf(h, c)[1] });
  const length = chain(values, FNV[0], step, (h, c) => {
    made.product(isMixedFirst ? h ^ c : h, FNV[1]);
    made.result(...wordsOf(h, c));
  });
  if (length < FEWEST) return null;
  return { compared: `${length} letters in a row`, made, constants: USES_FNV, unit: 'letters' };
}

/** The register of a CRC after each byte. With a table only these are made, bit by bit also the ones between. */
function crc(values, poly) {
  const made = new Made();
  const bits = (x, note) => {
    let c = u32(x);
    for (let n = 0; n < 8; n++) {
      note?.(c >>> 1);
      c = u32(c & 1 ? (c >>> 1) ^ poly : c >>> 1);
      note?.(c);
    }
    return c;
  };
  const all = (x) => made.add(x);
  const entries = range(256, (n) => bits(n, all)); // A table can be made in the same run
  let isEnded = false;
  const step = (h, byte) => {
    const c = bits(h ^ byte);
    const isByte = byte < 256 && (values.has(u32(h ^ byte)) || values.has((h ^ byte) & 255));
    return { words: [isByte ? c : NaN], next: c, isPlain: ((h ^ byte) & 255) === 0 }; // A zero shows no polynomial
  };
  const length = chain(values, 0xffffffff, step, (h, byte) => {
    const c = bits(h ^ byte, all);
    made.add(h, h ^ byte, h >>> 8, (h ^ byte) >>> 8, entries[(h ^ byte) & 255], ~c);
    made.result(c);
    isEnded ||= values.has(u32(~c));
  });
  if (length < FEWEST || !isEnded) return null;
  return { compared: `${length} letters in a row`, made, constants: [`^ ${poly}`], unit: 'times' };
}

const MURMUR = [0xcc9e2d51, 0x1b873593, 0xe6546b64];
/** The rounds have to follow each other: all but those with the first number begin with what another one gave. */
function murmur3(values) {
  const has = (...words) => words.every((x) => values.has(x));
  const made = new Made();
  const words = new Map(); // The mixture of a word -> what is made for it
  for (const k of values) {
    const first = times(k, MURMUR[0]);
    const mixed = times(turn(first, 15), MURMUR[1]);
    if (k && has(first, turn(first, 15), mixed)) words.set(mixed, [k, first, turn(first, 15), mixed]);
  }
  words.set(0, [0]); // A word that is zero shows only in its round
  const afterOf = (x) => u32(times(turn(x, 13), 5) + MURMUR[2]);
  const isRound = (x) => x && has(x, turn(x, 13), afterOf(x));
  const rounds = [];
  const budget = new Budget();
  for (const x of values) {
    if (!isRound(x) || !budget.take(words.size)) continue;
    for (const [mixed, [word]] of words) {
      const from = u32(x ^ mixed);
      // The state itself is no word of a text.
      if (has(from) && !(from === word && from > LARGE)) rounds.push({ x, mixed, from });
    }
  }
  const given = new Set(rounds.map(({ x }) => afterOf(x)));
  // With a word that is zero everything would be its own beginning.
  const real = rounds.filter(({ from, mixed }) => mixed || given.has(from));
  const starts = new Set(real.map((r) => r.from).filter((h) => !given.has(h)));
  if (!real.some((r) => r.mixed) || starts.size > 1) return null;
  const used = new Set([0]);
  const addWord = (mixed) => {
    const [k, first, turned] = words.get(mixed);
    made.add(...words.get(mixed));
    made.product(k, MURMUR[0]);
    if (first !== undefined) made.product(turned, MURMUR[1]);
  };
  for (const { x, mixed, from } of real) {
    used.add(mixed);
    made.add(from, x, turn(x, 13), times(turn(x, 13), 5));
    addWord(mixed);
    made.result(afterOf(x));
  }
  // What is left at the end is mixed in without a round.
  const rests = [0];
  for (const mixed of words.keys()) {
    if (used.has(mixed) || ![...given].some((h) => has(u32(h ^ mixed)))) continue;
    addWord(mixed);
    rests.push(mixed);
  }
  const count = new Set(real.map((r) => r.x)).size;
  const before = new Map(real.map(({ x, from }) => [afterOf(x), from]));
  const goesOn = new Set(real.map((r) => r.from));
  const isMixedIn = (last) => rests.some((rest) => isMixed(values, u32(last ^ rest)));
  const isEnded = (last) => {
    const seen = new Set();
    for (let h = last; before.has(h) && !seen.has(h); h = before.get(h)) seen.add(h);
    // Some copies make a round of each letter, not of four.
    const lengths = [seen.size, ...range(4, (n) => seen.size * 4 + n)];
    return rests.some((rest) => lengths.some((n) => isMixed(values, u32(last ^ rest ^ n))));
  };
  const constants = [`+ ${MURMUR[2]}`, `* ${MURMUR[0]}`, `* ${MURMUR[1]}`];
  const compared = count > 1 ? `${count} rounds` : 'a round';
  const left = [...before.keys()].filter((h) => !goesOn.has(h) && !isEnded(h));
  const lacks = left.every(isMixedIn) ? 'the final mix follows without the length' : 'the final mix does not follow';
  const open = left.length ? `its calculation: ${compared}, but ${lacks}` : null;
  return { compared, open, made, constants, unit: 'rounds' };
}
const FINAL = [0x85ebca6b, 0xc2b2ae35];
/** Whether the final mix of this number was recorded. */
function isMixed(values, h) {
  const a = u32(h ^ (h >>> 16));
  return [h, a, times(a, FINAL[0])].every((x) => values.has(x));
}
function finalMix(values) {
  const made = new Made();
  let isShown = false; // A small number has nothing to shift: its first step shows nothing
  for (const h of values) {
    const a = u32(h ^ (h >>> 16));
    const b = times(a, FINAL[0]);
    const c = u32(b ^ (b >>> 13));
    const d = times(c, FINAL[1]);
    const end = u32(d ^ (d >>> 16));
    if (!h || ![a, b, c, d, end].every((x) => values.has(x))) continue;
    isShown ||= h > LARGE;
    made.add(h, a, c);
    made.product(a, FINAL[0]);
    made.product(c, FINAL[1]);
    made.result(b, d, end);
  }
  if (!isShown) return null;
  return { compared: 'a whole one', made, constants: FINAL.map((n) => `* ${n}`), unit: 'times' };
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
  if (!values.has(left) || !values.has(right) || !values.has(middle)) return;
  const rights = partners(values, key[at + 1], (k) => u32(right + k));
  for (const p of partners(values, key[at], (k) => u32(left + k))) {
    for (const q of rights) {
      const [a, b] = [u32(left + p), u32(right + q)];
      // Three words are joined, in whatever order.
      const term = u32(a ^ middle ^ b);
      if (!values.has(term)) continue;
      const isJoined = values.has(u32(a ^ middle)) || values.has(u32(b ^ middle)) || values.has(u32(a ^ b));
      if (isJoined) yield [term, key.with(at, p).with(at + 1, q)];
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
  const placeOf = (sum, isFirst) => (isX ? (isFirst ? sum : sum >>> 11) & 3 : isFirst ? 0 : 2);
  const sumAt = (n, sum) => ((n % 2 === 0) === isX ? sum : u32(sum + DELTA));
  const next = (n, now) => {
    const isFirst = n % 2 === 0;
    const sum = sumAt(n, now.sum);
    if (!values.has(sum)) return [];
    return halves(values, { ...now, sum, isFirst }, { at: placeOf(sum, isFirst), mix });
  };
  const sum = isX ? 0 : DELTA;
  if (!range(32, (n) => u32(DELTA * (n + 1))).every((x) => values.has(x))) return null;
  const made = new Made();
  const keys = [];
  const starts = new Set();
  const words = new Set(); // What the blocks that were found have in their rounds
  let blocks = 0;
  const shifted = [...values].filter((b) => [b << 4, b >>> 5].every((x) => values.has(u32(x))));
  // What a word grows to is mixed in the next half round, so only words whose mixture was recorded can come out.
  const mixed = isX ? [...values].filter((x) => values.has(u32(((x << 4) ^ (x >>> 5)) + x))) : shifted;
  const isOther = (b) => !words.has(b) && !starts.has(b);
  // Each time for one key more. A block with another key leaves the words of its rounds over.
  while (!blocks || shifted.filter(isOther).length >= 32) {
    const count = blocksOfNextKey(keys.map(String));
    if (count === null) return null;
    if (!count) break;
    blocks += count;
  }
  if (!blocks) return null;
  const compared = blocks === 1 ? '32 rounds' : `${blocks} blocks of 32 rounds`;
  return { compared, made, constants: [`+ ${DELTA}`], unit: 'rounds', ...hiddenOrder(keys, 'its key') };

  // How many blocks were found with a key that is not one of `old`. Null when it is another cipher.
  function blocksOfNextKey(old) {
    const seen = new Set();
    let known = null; // The key of its first block: the others are found faster with it
    let budget = new Budget(MOST / 4);
    // The same words can be the beginning with both keys.
    for (const b of shifted.filter((x) => !words.has(x) || starts.has(x))) {
      // That there is another key is known here, and each beginning of a block that was found costs as much.
      if (old.length) budget = new Budget(MOST / 4);
      for (const [term, key] of mix(values, { key: known ?? Array(4).fill(undefined), sum, at: 0, from: b })) {
        if (!budget.take(mixed.length)) break;
        for (const after of mixed) {
          const a = u32(after - term);
          if (!values.has(a) || seen.has(`${a} ${b}`)) continue;
          for (const end of follow({ v: [after, b], key, sum }, 63, (n, state) => next(n + 1, state))) {
            // One round more is another cipher. Its last 32 rounds can look like whole ones when the key is zero.
            if ([...next(64, end)].length) return null;
            if (old.includes(String(end.key))) continue;
            seen.add(`${a} ${b}`);
            starts.add(b);
            known ??= end.key;
            keys.push(end.key);
            replay([a, b], end.key);
          }
        }
      }
    }
    return seen.size;
  }
  function replay(v, key) {
    let now = 0;
    made.add(...v, 0, ...key.filter((k) => k !== undefined));
    for (let n = 0; n < 64; n++) {
      const isFirst = n % 2 === 0;
      now = n === 0 ? sum : sumAt(n, now);
      const x = v[isFirst ? 1 : 0];
      const at = placeOf(now, isFirst);
      const [left, right] = [u32(x << 4), x >>> 5];
      made.add(now, u32(now + DELTA), left, right);
      let term;
      if (isX) {
        term = u32((u32(left ^ right) + x) ^ u32(now + key[at]));
        made.add(left ^ right, u32(left ^ right) + x, now + key[at], term);
      } else term = made.xor(left + key[at], x + now, right + key[at + 1]);
      v[isFirst ? 0 : 1] = u32(v[isFirst ? 0 : 1] + term);
      made.result(v[isFirst ? 0 : 1]);
      words.add(v[isFirst ? 0 : 1]);
    }
  }
}

/** By name: what of the algorithm was found among the recorded numbers, or null. */
const RUNS = {
  MD4: (values) => fourWords(values, MD4),
  MD5: (values) => fourWords(values, MD5),
  'SHA-1': (values) => grown(values, SHA1),
  'SHA-256': (values) => grown(values, SHA256),
  'RIPEMD-160': (values) => ripemd(values, RIPEMD160),
  'RIPEMD-128': (values) => ripemd(values, RIPEMD128),
  'FNV-1a, 32 bit': (values) => fnv(values, true),
  'FNV-1, 32 bit': (values) => fnv(values, false),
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
 * The line of a calculation that gave something else at some time: { fits, ran, isConstant }, or null. A line with a
 * constant of the algorithm may never do so, and for each result there has to be a line that never did. Other lines
 * give a right word by accident: `b & c` can be the same as `b`.
 */
function wrongLine({ lines, withConstant }, { made, constants }) {
  const known = new Set(constants.flatMap((c) => [...(withConstant.get(c) ?? [])]));
  const wrong = [];
  const best = new Map(); // Result -> the line that gives it and was right most often
  const look = (results, isConstant) => {
    const now = { ran: results.length, isConstant };
    now.fits = results.filter((list) => list.some((x) => made.words.has(x))).length;
    if (isConstant && now.fits < now.ran) wrong.push(now);
    for (const x of results.flat()) {
      if (made.results.has(x) && share(now) > share(best.get(x))) best.set(x, now);
    }
  };
  for (const [line, times] of lines) {
    if (known.has(line)) look(times, true);
    const most = times.reduce((n, list) => Math.max(n, list.length), 0);
    for (let n = 0; n < most; n++) {
      look(times.filter((list) => n < list.length).map((list) => [list[n]]), false); // prettier-ignore
    }
  }
  const byShare = (list) => list.toSorted((a, b) => share(a) - share(b))[0];
  const other = [...best.values()].filter((x) => x.fits < x.ran);
  return byShare(wrong) ?? byShare(other) ?? null;
}
const share = (line) => (line ? line.fits / line.ran : -1);
/**
 * Compares the calculation of one algorithm. `run`: what was recorded, as numbersOf() gives it, with `withConstant`:
 * Map of "operator constant" -> the lines that use it, or null without a run. Gives { compared: what was found whole,
 * if it was, notCompared: [what is open] }.
 */
export function compareRun(name, run) {
  if (!run?.values.size) return { notCompared: [NO_RUN] };
  if (!RUNS[name]) return { notCompared: [NO_COPY] };
  const found = RUNS[name](run.values);
  if (!found) return { notCompared: [NOT_WHOLE] };
  if (!run.lines.size) return { notCompared: ['its calculation: how often its rounds ran is not known'] };
  const worst = wrongLine(run, found);
  if (worst) {
    const what = worst.isConstant ? found.unit : 'results of one of its lines';
    const count = `${worst.fits} of ${worst.ran} ${what}`.replace(' times', ' times that it ran');
    return { notCompared: [`its calculation: only ${count} in the recording are those of the standard`] };
  }
  if (found.open) return { notCompared: [found.open] };
  const around = AROUND.find(([names]) => names.test(name))[1];
  return { compared: found.compared, notCompared: [around, ...(found.unseen ? [found.unseen] : [])] };
}
/**
 * What some steps of a lifted recording read and made, as 32 bits without a sign: { values: all numbers, lines: Map of
 * the address of an instruction -> for each time that it ran a list of the numbers that it gave the program }.
 * `addressed`: the numbers of which the addresses of these steps were made.
 */
export function numbersOf(steps, addressed = []) {
  const values = new Set(addressed);
  const lines = new Map();
  const add = (v) => Number.isInteger(v) && values.add(u32(v));
  for (const { pc, stretches = [] } of steps) {
    const given = [];
    for (const { effects } of stretches) {
      for (const { v, target } of effects) {
        add(v);
        // Without a target it is a register of the VM itself.
        if (target && Number.isInteger(v)) given.push(u32(v));
      }
    }
    if (!given.length) continue;
    if (!lines.has(pc)) lines.set(pc, []);
    lines.get(pc).push(given);
  }
  return { values, lines };
}
