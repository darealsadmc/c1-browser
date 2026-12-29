// Inputs for trying formulas: the values at which numbers of a computer change their behaviour, the constants of the
// formulas and their neighbours, and random ones. The same on every computer, so an answer can be had again.
export const KINDS = {
  i32: 'whole numbers from -2147483648 to 2147483647',
  u32: 'whole numbers from 0 to 4294967295',
  u16: 'whole numbers from 0 to 65535',
  u8: 'whole numbers from 0 to 255',
  bool: 'true and false',
  i64: 'BigInts of 64 bits with a sign',
  u64: 'BigInts of 64 bits without a sign',
  number: 'every number of JavaScript, also fractions, NaN and Infinity',
  text: 'texts',
};
const WHOLE = [
  ...[0, 1, 2, 3, 4, 5, 7, 8, 15, 16, 31, 32, 33, 63, 64, 127, 128, 255, 256, 32767, 32768, 65535, 65536],
  ...[0x55555555, 0xaaaaaaaa, 0x7fffffff, 0x80000000, 0xffffffff],
];
const FRACTIONS = [0.5, 1.5, 0.1, -0, NaN, Infinity, 2 ** 32, 2 ** 53, 2 ** 53 + 2, 1e300, 5e-324];
const TEXTS = ['', '0', 'a', 'abc', ' 7', '\u00e9', '\u20ac', '\ud83d\ude00', 'a longer text with 12 numbers'];
const CASTS = {
  i32: (n) => n | 0,
  u32: (n) => n >>> 0,
  u16: (n) => n & 65535,
  u8: (n) => n & 255,
  bool: (n) => !!(n & 1),
  i64: (n) => BigInt.asIntN(64, BigInt(Math.trunc(n))),
  u64: (n) => BigInt.asUintN(64, BigInt(Math.trunc(n))),
  number: (n) => n,
  text: (n) => String.fromCharCode(n & 65535),
};
const SIZES = { bool: 2, u8: 256, u16: 65536 };

// Numerical Recipes' "quick" generator, whitened. Good enough to choose inputs, and the same everywhere.
export function randomFrom(seed) {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    let y = x ^ (x >>> 15);
    y = Math.imul(y, 0x2c1b3c6d);
    return (y ^ (y >>> 13)) >>> 0;
  };
}

function edgesOf(kind, constants) {
  if (kind === 'text') return [...TEXTS, ...constants.filter((c) => typeof c === 'string')];
  const near = constants
    .filter((c) => typeof c === 'number' || typeof c === 'bigint')
    .map(Number)
    .filter(Number.isFinite)
    .flatMap((c) => [c, c - 1, c + 1, -c]);
  const all = [...WHOLE, ...near, ...WHOLE.map((n) => -n)];
  if (/64$/.test(kind)) all.push(2 ** 62, 2 ** 63, -(2 ** 63), 2 ** 32, -(2 ** 32));
  if (kind === 'number') all.push(...FRACTIONS, ...FRACTIONS.map((n) => -n));
  return [...new Set(all.map(CASTS[kind]))];
}
function anyOf(kind, next) {
  if (kind === 'text') return Array.from({ length: next() % 12 }, () => String.fromCharCode(next() % 7 ? 32 + (next() % 95) : next() & 65535)).join(''); // prettier-ignore
  if (/64$/.test(kind)) {
    const n = ((BigInt(next()) << 32n) | BigInt(next())) >> BigInt(next() % 4 ? 0 : next() % 64);
    return kind === 'i64' ? BigInt.asIntN(64, next() % 2 ? n : -n) : n;
  }
  // Small ones as often as large ones, because sums and shifts of large ones look alike.
  const whole = next() >>> (next() % 2 ? 0 : next() % 32);
  if (kind !== 'number') return CASTS[kind](next() % 2 ? whole : -whole);
  return (next() % 2 ? 1 : -1) * whole * (next() % 2 ? 1 : 2 ** ((next() % 80) - 60));
}

/** Whether a value is one of a kind: 256 is no u8. */
export const isOfKind = (v, kind) => (kind === 'text' ? typeof v === 'string' : Object.is(CASTS[kind](Number(v)), v));

/** How many inputs there are in all, or Infinity when they are too many to try. */
export const countOf = (kinds) => kinds.reduce((n, kind) => n * (SIZES[kind] ?? Infinity), 1);

/** At most `tries` lists with one value for each kind. All there are, when that is not more. */
export function* inputsFor(kinds, constants, tries) {
  if (countOf(kinds) <= tries) {
    yield* all(kinds.map((kind) => Array.from({ length: SIZES[kind] }, (_, n) => CASTS[kind](n))));
    return;
  }
  const next = randomFrom(0x43310001);
  const edges = kinds.map((kind) => edgesOf(kind, constants));
  let left = tries;
  const product = edges.reduce((n, list) => n * list.length, 1);
  if (product <= tries / 2) {
    for (const input of all(edges)) {
      left--;
      yield input;
    }
  }
  for (; left > 0; left--)
    yield kinds.map((kind, n) => (next() % 3 ? anyOf(kind, next) : edges[n][next() % edges[n].length]));
}
/** Simpler values to try in the place of one: the simplest first. */
export function simplerThan(v) {
  if (typeof v === 'string') return [...new Set(['', v.slice(0, v.length >> 1), v.slice(1), v.slice(0, -1)])];
  if (typeof v === 'boolean') return v ? [false] : [];
  if (typeof v === 'bigint') return [0n, 1n, 2n, -v, v / 2n, v - 1n].filter((n) => n !== v && sizeOf(n) < sizeOf(v));
  const all = [0, 1, 2, -v, Math.trunc(v), Math.trunc(v / 2), v - Math.sign(v)];
  return all.filter((n) => !Object.is(n, v) && (Number.isNaN(v) || sizeOf(n) < sizeOf(v)));
}
// Below zero counts as a little more, so that 3 is simpler than -3.
const sizeOf = (n) => (n < 0 ? Number(-n) + 0.5 : Number(n));

function* all([first, ...rest]) {
  if (!first) yield [];
  else for (const value of first) for (const more of all(rest)) yield [value, ...more];
}
