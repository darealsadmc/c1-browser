// What src/algorithms.js knows: hashes, ciphers and generators with their constants, and tables. Constants that follow
// from a rule are calculated, so that none of them can be written down wrong.

// `needs`: a constant, or [operator, constant] for one that has to be used that way. `any`: one of several spellings.
// `steps`: what has to be an operand of what. `weak`: without the whole shape it says nothing.
const mul = (n) => ['*', n];
export const KNOWN = [
  { name: 'FNV-1a, 32 bit', needs: [0x811c9dc5], any: [[mul(0x1000193)], shifts(1, 4, 7, 8, 24)], order: ['^', '*'] },
  { name: 'FNV-1, 32 bit', needs: [0x811c9dc5], any: [[mul(0x1000193)], shifts(1, 4, 7, 8, 24)], order: ['*', '^'] },
  {
    name: 'MurmurHash3, 32 bit',
    needs: [mul(0xcc9e2d51), mul(0x1b873593), ['+', 0xe6546b64], mul(5), ['<<', 15], ['<<', 13]],
  },
  { name: 'MurmurHash3, final mix', needs: [mul(0x85ebca6b), mul(0xc2b2ae35), ['>>>', 16], ['>>>', 13]] },
  { name: 'MurmurHash2', needs: [mul(0x5bd1e995), ['>>>', 24], ['>>>', 13], ['>>>', 15]] },
  { name: 'xxHash32', needs: [mul(0x9e3779b1), mul(0x85ebca77), mul(0xc2b2ae3d), mul(0x27d4eb2f), 0x165667b1] },
  {
    name: 'cyrb53',
    needs: [0xdeadbeef, 0x41c6ce57, mul(0x9e3779b1), mul(0x5f356495), mul(0x85ebca6b), mul(0xc2b2ae35)],
  },
  { name: 'djb2', needs: [5381], any: [[mul(33)], [['<<', 5]]], weak: true },
  { name: 'sdbm', needs: [], any: [[mul(65599)], [['<<', 6], ['<<', 16], '-']], weak: true }, // prettier-ignore
  { name: 'Java hashCode', needs: ['charCodeAt'], any: [[mul(31)], [['<<', 5], '-']], weak: true },
  {
    name: 'TEA',
    needs: [DELTA(), ['<<', 4], ['>>>', 5], '^'],
    not: [
      ['&', 3],
      ['>>>', 3],
    ],
  },
  { name: 'XTEA', needs: [DELTA(), ['<<', 4], ['>>>', 5], ['>>>', 11], ['&', 3]] },
  { name: 'XXTEA', needs: [DELTA(), ['>>>', 5], ['<<', 2], ['>>>', 3], ['<<', 4], ['&', 3]] },
  {
    name: 'CRC-32, polynomial 0xedb88320',
    needs: [
      ['^', 0xedb88320],
      ['>>>', 1],
      ['&', 1],
    ],
  },
  {
    name: 'CRC-32C, polynomial 0x82f63b78',
    needs: [
      ['^', 0x82f63b78],
      ['>>>', 1],
      ['&', 1],
    ],
  },
  {
    name: 'Adler-32',
    needs: [
      ['%', 65521],
      ['<<', 16],
    ],
  },
  { name: 'ChaCha or Salsa20', needs: [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574] },
  {
    name: 'mulberry32',
    needs: [
      ['+', 0x6d2b79f5],
      ['>>>', 15],
      ['>>>', 7],
      ['>>>', 14],
    ],
  },
  { name: 'xorshift32', needs: [['<<', 13], ['>>>', 17], ['<<', 5], '^'], weak: true },
  {
    name: 'Mersenne Twister',
    needs: [0x9908b0df, 0x9d2c5680, 0xefc60000, ['>>>', 11], ['<<', 7], ['<<', 15], ['>>>', 18]],
  },
  { name: 'a linear congruential generator', needs: [], any: [[mul(1103515245), ['+', 12345]], [mul(1664525), ['+', 1013904223]], [mul(16807)], [mul(48271)]] }, // prettier-ignore
];
function shifts(...by) {
  return by.map((n) => ['<<', n]);
}
// Added in one version, subtracted in the other, or counted down from its multiple.
function DELTA() {
  return { either: [['+', 0x9e3779b9], ['-', 0x9e3779b9], ['+', 0x61c88647], ['-', 0x61c88647]] }; // prettier-ignore
}

// What stands in a table is known by calculation, so none has to be written down here.
const crcTable = (poly) =>
  Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ poly : c >>> 1;
    return c >>> 0;
  });
function sbox() {
  const box = new Array(256);
  let [p, q] = [1, 1];
  do {
    p = (p ^ (p << 1) ^ (p & 128 ? 0x11b : 0)) & 255;
    q ^= q << 1;
    q ^= q << 2;
    q = (q ^ (q << 4)) & 255;
    if (q & 128) q ^= 9;
    const turn = (n) => ((q << n) | (q >> (8 - n))) & 255;
    box[p] = q ^ turn(1) ^ turn(2) ^ turn(3) ^ turn(4) ^ 0x63;
  } while (p !== 1);
  box[0] = 0x63;
  return box;
}
// Whole bits of the fraction of a root, for the constants of SHA-512.
function fraction64(prime, power) {
  const n = BigInt(prime) << BigInt(64 * power);
  let root = BigInt(Math.floor(prime ** (1 / power) * 2 ** 30)) << 34n;
  for (let before = 0n; before !== root;) {
    before = root;
    root = power === 2 ? (root + n / root) >> 1n : (2n * root + n / (root * root)) / 3n;
  }
  while (root ** BigInt(power) > n) root--;
  while ((root + 1n) ** BigInt(power) <= n) root++;
  return BigInt.asUintN(64, root);
}
const primes = (count) => {
  const out = [];
  for (let n = 2; out.length < count; n++) if (out.every((p) => n % p)) out.push(n);
  return out;
};
const HALVES = [(x) => Number(x >> 32n), (x) => Number(x & 0xffffffffn)];
const cubes = () => primes(80).map((p) => fraction64(p, 3));

export const TABLES = [
  ['CRC-32 table', () => crcTable(0xedb88320)],
  ['CRC-32C table', () => crcTable(0x82f63b78)],
  ['AES S-box', sbox],
  ['AES inverse S-box', () => sbox().reduce((out, v, n) => ((out[v] = n), out), [])],
  ['MD5', () => Array.from({ length: 64 }, (_, n) => Math.floor(Math.abs(Math.sin(n + 1)) * 2 ** 32))],
  ['SHA-256', () => cubes().slice(0, 64).map(HALVES[0])],
  ['SHA-512', () => cubes().flatMap((x) => HALVES.map((half) => half(x)))],
  ['SHA-512, upper halves', () => cubes().map(HALVES[0])],
  ['SHA-512, lower halves', () => cubes().map(HALVES[1])],
].map(([name, make]) => ({ name, make, values: null }));
export const valuesOf = (table) => (table.values ??= table.make());
export const tableNamed = (name) => TABLES.find((t) => t.name === name);

// Hashes that begin with the same numbers. `all`: every other constant of a member, `table`: the one it needs,
// `uses`: what is done with small numbers, `turns`: all distances by which it turns a word to the left, `orders`: how
// a list can hold these. The best known ones come first.
const ROUNDS = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc];
const PARALLEL = [0x50a28be6, 0x5c4dd124, 0x6d703ef3];
const WORD = 32; // Bits
const RIPEMD_TURNS = [5, 6, 7, 8, 9, 11, 12, 13, 14, 15];
// For each of the four rounds of MD5. A list holds them once, or for each of the 64 steps, or one round alone.
const MD5_TURNS = [
  [7, 12, 17, 22],
  [5, 9, 14, 20],
  [4, 11, 16, 23],
  [6, 10, 15, 21],
];
const ordersOf = (rounds) => [rounds.flat(), rounds.flatMap((r) => [r, r, r, r].flat()), ...rounds];
const roots = (power) => primes(8).map((p) => fraction64(p, power));
export const FAMILIES = [
  {
    start: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476],
    members: [
      { name: 'MD5', all: [], table: 'MD5', turns: MD5_TURNS.flat(), orders: ordersOf(MD5_TURNS) },
      // SHA-0 differs only in that it does not turn the words by one.
      { name: 'SHA-1', all: [0xc3d2e1f0, ...ROUNDS, 0xca62c1d6], turns: [1, 5, 30] },
      {
        name: 'RIPEMD-160',
        all: [0xc3d2e1f0, ...ROUNDS, 0xa953fd4e, ...PARALLEL, 0x7a6d76e9],
        turns: [...RIPEMD_TURNS, 10],
      },
      { name: 'MD4', all: ROUNDS.slice(0, 2), turns: [3, 7, 11, 19, 5, 9, 13, 15] },
      { name: 'RIPEMD-128', all: [...ROUNDS, ...PARALLEL], turns: RIPEMD_TURNS },
    ],
  },
  {
    start: roots(2).flatMap((x) => HALVES.map((half) => half(x))),
    least: 12, // The upper halves alone are those of the next family
    members: [
      { name: 'SHA-512', all: [], table: 'SHA-512' },
      { name: 'BLAKE2b', all: [], uses: [['<<', 1], ['>>>', 24], ['>>>', 16]] }, // prettier-ignore
    ],
  },
  {
    start: roots(2).map(HALVES[0]),
    members: [
      {
        name: 'SHA-256',
        all: [],
        table: 'SHA-256',
        uses: [3, 10].map((n) => ['>>>', n]),
        turns: [2, 13, 22, 6, 11, 25, 7, 18, 17, 19].map((right) => WORD - right),
      },
      { name: 'BLAKE2s or BLAKE3', all: [], turns: [16, 20, 24, 25] },
    ],
  },
];
