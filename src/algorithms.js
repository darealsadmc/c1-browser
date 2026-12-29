// Names known hashes, ciphers and generators in decompiled code, by their constants and by what is done with them.
//
// How sure an answer is:
//   strong     every constant is there and used the way the algorithm uses it. A copy that somebody changed can look
//              the same, so only its results prove that it is the original
//   likely     the constants are there, but not everything that is done with them was seen
//   possible   only a sign that other code can have as well
import { isNum } from './flow.js';
import { same, walk } from './formula.js';

const str = JSON.stringify;
const u32 = (n) => n >>> 0;
const hex = (n) => (n > 255 ? `0x${n.toString(16)}` : String(n));

// `needs`: a constant, or [operator, constant] for one that has to be used that way. `any`: one of several spellings.
// `steps`: what has to be an operand of what. `weak`: without the whole shape it says nothing.
// `own`: what only this member of a `family` has. Without any of it, only the family can be named.
const mul = (n) => ['*', n];
const MD_START = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
const MD_FAMILY = 'MD5 or SHA-1';
const KNOWN = [
  { name: 'FNV-1a, 32 bit', needs: [0x811c9dc5], any: [[mul(0x1000193)], shifts(1, 4, 7, 8, 24)], order: ['^', '*'] },
  { name: 'FNV-1, 32 bit', needs: [0x811c9dc5], any: [[mul(0x1000193)], shifts(1, 4, 7, 8, 24)], order: ['*', '^'] },
  { name: 'MurmurHash3, 32 bit', needs: [mul(0xcc9e2d51), mul(0x1b873593), ['+', 0xe6546b64], mul(5)] },
  { name: 'MurmurHash3, final mix', needs: [mul(0x85ebca6b), mul(0xc2b2ae35), ['>>>', 16], ['>>>', 13]] },
  { name: 'MurmurHash2', needs: [mul(0x5bd1e995), ['>>>', 24]] },
  { name: 'xxHash32', needs: [mul(0x9e3779b1), mul(0x85ebca77), mul(0xc2b2ae3d)] },
  { name: 'cyrb53', needs: [0xdeadbeef, 0x41c6ce57, mul(0x9e3779b1), mul(0x5f356495)] },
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
    name: 'CRC-32',
    needs: [
      ['^', 0xedb88320],
      ['>>>', 1],
      ['&', 1],
    ],
  },
  {
    name: 'CRC-32C',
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
  { name: 'MD5', needs: MD_START, table: 'MD5', not: [0xc3d2e1f0], family: MD_FAMILY },
  {
    name: 'SHA-1',
    needs: [...MD_START, 0xc3d2e1f0, 0x5a827999, 0x6ed9eba1],
    own: [0xc3d2e1f0, 0x8f1bbcdc, 0xca62c1d6],
    family: MD_FAMILY,
  },
  { name: 'SHA-256', needs: [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a], table: 'SHA-256' },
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
  { name: 'Mersenne Twister', needs: [0x9908b0df, 0x9d2c5680, 0xefc60000] },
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
const fractions = (root, count) => {
  const primes = [];
  for (let n = 2; primes.length < count; n++) if (primes.every((p) => n % p)) primes.push(n);
  return primes.map((p) => Math.floor((root(p) % 1) * 2 ** 32));
};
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
const TABLES = [
  ['CRC-32 table', () => crcTable(0xedb88320)],
  ['CRC-32C table', () => crcTable(0x82f63b78)],
  ['AES S-box', sbox],
  ['AES inverse S-box', () => sbox().reduce((out, v, n) => ((out[v] = n), out), [])],
  ['MD5', () => Array.from({ length: 64 }, (_, n) => Math.floor(Math.abs(Math.sin(n + 1)) * 2 ** 32))],
  ['SHA-256', () => fractions(Math.cbrt, 64)],
].map(([name, make]) => ({ name, make, values: null }));
const NEEDED = 8; // Entries of a table that have to be right
const valuesOf = (table) => (table.values ??= table.make());

// Tables that the program read from: [{ name, sure, found, object }]
export function tablesIn(initial) {
  const lists = new Map();
  for (const [place, v] of initial.cells) {
    const [, id, key] = /^(\d+)\.(\d+)$/.exec(place) ?? [];
    if (id === undefined || !Number.isInteger(v)) continue;
    if (!lists.has(id)) lists.set(id, []);
    lists.get(id).push([Number(key), u32(v)]);
  }
  const out = [];
  for (const [id, entries] of lists) {
    if (entries.length < NEEDED) continue;
    for (const table of TABLES) {
      if (!entries.every(([n, v]) => valuesOf(table)[n] === v)) continue;
      const read = `${entries.length} of ${table.values.length} entries read, all of them right`;
      out.push({ name: table.name, sure: 'strong', found: [read], object: Number(id) });
    }
  }
  return out;
}

// What the formulas of one function do with constants. `at`: the address where a constant was used first.
function usesIn(blocks) {
  const statements = blocks.flatMap((b) => b.body);
  // A register that only ever holds one number is that number.
  const held = new Map();
  for (const s of statements) {
    const key = str(s.to);
    if (!held.has(key)) held.set(key, s.f);
    else if (!same(held.get(key), s.f)) held.set(key, null);
  }
  const valueOf = (f) => {
    const g = isNum(f) ? f : held.get(str(f));
    return g && isNum(g) && Number.isInteger(g[1]) ? u32(g[1]) : undefined;
  };
  const seen = new Map(); // "constant", "operator constant" or "operator" -> address
  const note = (key, pc) => seen.has(key) || seen.set(key, pc);
  const look = (f, pc) => {
    for (const g of walk(f)) {
      const n = isNum(g) ? valueOf(g) : undefined;
      if (n !== undefined) note(`${n}`, pc);
      const [op, a, b] = operation(g);
      if (!op) continue;
      note(op, pc);
      for (const [x, isLeft] of [
        [a, true],
        [b, false],
      ]) {
        const v = x && valueOf(x);
        // 1 << n and n - 5 are not n << 1 and 5 - n.
        if (v !== undefined && !(isLeft && /^(<<|>>|-|%)/.test(op))) note(`${op} ${v}`, pc);
        if (v !== undefined && op === '-' && !isLeft) note(`+ ${u32(-v)}`, pc);
      }
    }
  };
  const ending = (end, pc) => {
    if (end.test) [look(end.test, pc), ending(end.yes, pc), ending(end.no, pc)];
    if (end.returns) look(end.returns, pc);
  };
  for (const b of blocks) {
    for (const s of b.body) [look(s.f, s.pc), look(s.to, s.pc)];
    ending(b.end, b.pc);
  }
  return { seen, orders: ordersIn(blocks, valueOf) };
}
// Math.imul(a, b) and a * b are one operation here, and >> is as good as >>> for a shape.
function operation(g) {
  if (g[0] === 'invoke' && g[1][0] === 'cell') {
    const name = g[1][2][1];
    return name === 'imul' ? ['*', g[3], g[4]] : name === 'charCodeAt' ? [name] : [];
  }
  if (g[0] === 'call') return g[1] === 'imul' ? ['*', g[3], g[4]] : [g[1]];
  if (g[0] === 'char') return ['charCodeAt'];
  if (g[0] === 'imul') return ['*', g[1], g[2]];
  if (g[0] === '>>') return ['>>>', g[1], g[2]];
  return /^\W+$/.test(g[0]) && g.length === 3 ? g : [];
}
// Whether the value that is multiplied was just mixed with ^ or the other way round, also over several statements.
function ordersIn(blocks, valueOf) {
  const orders = new Set();
  const bare = (f) => ((f[0] === '|' && valueOf(f[2]) === 0) || (f[0] === '>>>' && valueOf(f[2]) === 0) ? bare(f[1]) : f); // prettier-ignore
  for (const b of blocks) {
    const last = new Map();
    const from = (f) => bare(last.get(str(bare(f))) ?? bare(f));
    const isTimes = (f) => {
      const [op, x, y] = operation(f);
      if (op === '*') return [x, y].find((a) => a && valueOf(a) === undefined) ?? null;
      // h + (h << 1) + (h << 4) ...
      const shifted = op === '+' ? [...walk(f)].filter((g) => g[0] === '<<') : [];
      return shifted.length >= 4 ? shifted[0][1] : null;
    };
    for (const s of b.body) {
      for (const g of walk(s.f)) {
        const times = isTimes(g);
        if (times && from(times)[0] === '^') orders.add('^*');
        if (g[0] === '^' && g.slice(1).some((a) => isTimes(from(a)))) orders.add('*^');
      }
      last.set(str(s.to), s.f);
    }
  }
  return orders;
}

// Which member of a family the start values in one function belong to, or null. The numbers of the rounds can stand in
// another function or in a table; but a function that has start values of its own has its rounds for itself.
function memberOf(family, { seen }, used, tables) {
  const members = KNOWN.filter((k) => k.family === family);
  const isIn = (places, { own = [], table }) => {
    const has = (n) => places.some((u) => u.seen.has(String(n)));
    // A copy can have the numbers of its table one by one in the code.
    return own.some(has) || (!!table && valuesOf(TABLES.find((t) => t.name === table)).filter(has).length >= NEEDED);
  };
  const here = members.filter((k) => isIn([{ seen }], k));
  if (here.length) return here.length === 1 ? here[0].name : null;
  const others = used.filter((u) => !MD_START.every((n) => u.seen.has(String(n))));
  const elsewhere = members.filter((k) => isIn(others, k) || tables.some((t) => t.name === k.table));
  return elsewhere.length === 1 ? elsewhere[0].name : null;
}

// `functions`: [{ name, blocks }], `initial`: what the program found. [{ name, sure, found, missing, pc, in }]
export function algorithmsIn(functions, initial) {
  const tables = initial ? tablesIn(initial) : [];
  const out = [];
  const used = functions.map(({ name: inside, blocks }) => ({ inside, ...usesIn(blocks) }));
  for (const { inside, seen, orders } of used) {
    const has = (n) => seen.has(String(n));
    const member = memberOf(MD_FAMILY, { seen }, used, tables);
    const placeOf = (need) => {
      if (need.either) return need.either.map(placeOf).find((x) => x) ?? null;
      const key = Array.isArray(need) ? need.join(' ') : String(need);
      return seen.has(key) ? { key, pc: seen.get(key), need } : null;
    };
    for (const known of KNOWN) {
      if (known.not?.some(placeOf)) continue;
      const spellings = (known.any ?? [[]]).map((more) => [...known.needs, ...more]);
      const tried = spellings.map((needs) => ({ needs, found: needs.map(placeOf).filter(Boolean) }));
      const share = (t) => t.found.length / t.needs.length;
      const [{ needs, found }] = tried.sort((a, b) => share(b) - share(a));
      const table = known.table ? tables.find((t) => t.name === known.table) : null;
      const missing = needs.length - found.length;
      const isOrdered = !known.order || orders.has(known.order.join(''));
      const isWhole = !!table || TABLES.some((t) => t.name === known.table && valuesOf(t).every(has));
      const sure = judge({ known, found, missing, isOrdered, hasTable: !known.table || isWhole });
      if (!sure) continue;
      const name = known.family ? (member ?? known.family) : known.name;
      const isOther = known.family && member && member !== known.name;
      if (isOther || out.some((o) => o.in === inside && o.name === name)) continue;
      out.push({
        name,
        sure,
        found: found.map(({ key }) => key.replace(/\d+$/, (n) => hex(Number(n)))),
        missing: missing + (isOrdered ? 0 : 1) + (known.table && !isWhole ? 1 : 0),
        pc: Math.min(...found.map((f) => f.pc)),
        in: inside,
      });
    }
  }
  const named = tables.filter((t) => !out.some((o) => o.name === t.name));
  const label = (name) => (/ table|S-box/.test(name) ? name : `${name} table`);
  return [...best(out), ...named.map((t) => ({ ...t, name: label(t.name), missing: 0 }))];
}
const isRare = ({ need }) => {
  const n = Array.isArray(need) ? need[1] : need;
  return typeof n === 'number' && n > 0xffff;
};
function judge({ known, found, missing, isOrdered, hasTable }) {
  const rare = found.filter((f) => isRare(f) || f.need.either).length;
  if (!missing && isOrdered && hasTable) return known.weak ? 'possible' : 'strong';
  if (known.weak) return null;
  // The other order of the same two steps is another algorithm, which has an entry of its own.
  if (known.order && !isOrdered) return null;
  if (rare >= 2) return 'likely';
  return rare === 1 && missing <= 1 ? 'possible' : null;
}
// One place in a function has one name: the surest, and only what is as sure as that.
function best(list) {
  const RANK = ['possible', 'likely', 'strong'];
  const isBetter = (b, a) => b.in === a.in && RANK.indexOf(b.sure) > RANK.indexOf(a.sure);
  return list.filter((a) => !list.some((b) => isBetter(b, a) && a.found.some((f) => b.found.includes(f))));
}
