// What can be known about a WebAssembly module without running it: the texts in its memory, hashes and ciphers by their
// constants and tables, and the libraries it was made of.
import { FAMILIES, KNOWN, TABLES, valuesOf } from './algorithm-list.js';
import { compareRun } from './algorithm-runs.js';
import { algorithmsIn } from './algorithms.js';
import { readBody } from './wasm-body.js';
import { liftFunction, Unreadable } from './wasm-tree.js';
import { everyStatement, valuesOf as expressionsOf } from './wasm-tidy.js';

// ---- The memory a module begins with

const SHORTEST = 4; // Letters of a text
export class Memory {
  constructor(m) {
    // Segments that go to a place known before the start, by place.
    this.parts = m.data
      .filter((d) => d.use === 'active' && d.offset.length === 1 && d.offset[0].op === 'i32.const')
      .map((d) => ({ from: d.offset[0].value >>> 0, bytes: d.bytes, at: d.at, index: d.index }))
      .sort((a, b) => a.from - b.from);
    this.unplaced = m.data.length - this.parts.length;
  }
  partAt(address) {
    let [low, high] = [0, this.parts.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.parts[middle].from <= address) low = middle + 1;
      else high = middle;
    }
    const part = this.parts[low - 1];
    return part && address < part.from + part.bytes.length ? part : null;
  }
  // The text that begins at an address and ends with a zero or at the end of the segment, or null.
  textAt(address, longest = 60) {
    const part = this.partAt(address);
    if (!part) return null;
    const at = address - part.from;
    // In the middle of a word it is another number that only looks like an address.
    if (at > 0 && isLetter(part.bytes[at - 1]) && isLetter(part.bytes[at])) return null;
    let end = at;
    while (end < part.bytes.length && end - at < longest && isLetter(part.bytes[end])) end++;
    if (end - at < SHORTEST) return null;
    return Buffer.from(part.bytes.subarray(at, end)).toString('latin1') + (end - at === longest ? '…' : '');
  }
}
const isLetter = (b) => (b >= 32 && b < 127) || b === 9 || b === 10 || b === 13;

// ---- Algorithms by their constants

const OPERATORS = { add: '+', sub: '-', mul: '*', and: '&', or: '|', xor: '^', shl: '<<', shr_s: '>>', shr_u: '>>>', rem_u: '%', rem_s: '%' }; // prettier-ignore
// An expression in the form of src/formula.js, as far as algorithms are known by it.
function formulaOf(e) {
  const [type, does = ''] = e.op.split('.');
  if (e.op === 'i32.const') return ['num', e.value];
  if (e.op === 'i64.const') {
    if (e.value >= -(2n ** 31n) && e.value < 2n ** 32n) return ['num', Number(e.value)];
    // Two halves, as programs with numbers of 32 bits have them.
    return ['wide', ['num', Number(BigInt.asIntN(32, e.value >> 32n))], ['num', Number(BigInt.asIntN(32, e.value))]];
  }
  if (e.op === 'local.get') return ['var', `v${e.index}`];
  const args = e.args.map(formulaOf);
  if (/^i(32|64)$/.test(type) && OPERATORS[does]) return [OPERATORS[does], ...args];
  if (does === 'rotl' || does === 'rotr') {
    const by = args[1][0] === 'num' ? args[1][1] : null;
    const width = type === 'i32' ? 32 : 64;
    const left = by === null ? args[1] : ['num', does === 'rotl' ? by : width - by];
    const right = by === null ? args[1] : ['num', does === 'rotl' ? width - by : by];
    return ['|', ['<<', args[0], left], ['>>>', args[0], right]];
  }
  if (/^load/.test(does)) return ['cell', ['var', 'memory'], args[0]];
  return ['of', ...args];
}
const blocksOf = ({ body }) => [
  {
    pc: 0,
    end: {},
    body: [...everyStatement(body)].flatMap((s) =>
      expressionsOf(s).map((e) => ({
        pc: s.at[0] ?? e.at ?? 0,
        to: s.do === 'set' ? ['var', `v${s.to}`] : ['var', 'nothing'],
        f: formulaOf(e),
      })),
    ),
  },
];

// Constants of 64 bits that belong to one algorithm. Two or more make it likely. Nothing was run here, so no more is
// known.
const WIDE = [
  { name: 'FNV-1a or FNV-1, 64 bit', needs: [0xcbf29ce484222325n, 0x100000001b3n] },
  { name: 'xxHash64', needs: [0x9e3779b185ebca87n, 0xc2b2ae3d27d4eb4fn, 0x165667b19e3779f9n, 0x85ebca77c2b2ae63n, 0x27d4eb2f165667c5n] }, // prettier-ignore
  { name: 'MurmurHash3, 64 bit', needs: [0x87c37b91114253d5n, 0x4cf5ad432745937fn] },
  { name: 'MurmurHash3, 64 bit final mix', needs: [0xff51afd7ed558ccdn, 0xc4ceb9fe1a85ec53n] },
  { name: 'SipHash', needs: [0x736f6d6570736575n, 0x646f72616e646f6dn, 0x6c7967656e657261n, 0x7465646279746573n] },
  { name: 'SplitMix64', needs: [0x9e3779b97f4a7c15n, 0xbf58476d1ce4e5b9n, 0x94d049bb133111ebn] },
  { name: 'Poly1305', needs: [0x0ffffffc0fffffffn, 0x0ffffffc0ffffffcn] },
  { name: 'PCG', needs: [0x5851f42d4c957f2dn] },
];
function wideIn(code) {
  const seen = new Map();
  for (const i of code) {
    if (i.op !== 'i64.const') continue;
    const v = BigInt.asUintN(64, i.value);
    // `x + c` can be written as `x - (-c)`.
    for (const n of [v, BigInt.asUintN(64, -i.value)]) if (!seen.has(n)) seen.set(n, i.at);
  }
  return WIDE.flatMap(({ name, needs }) => {
    const found = needs.filter((n) => seen.has(n));
    if (!found.length || (found.length === 1 && needs.length > 1)) return [];
    const hex = (n) => `0x${n.toString(16)}`;
    const missing = needs.filter((n) => !seen.has(n)).map(hex);
    const pc = Math.min(...found.map((n) => seen.get(n)));
    // One number alone can stand in other code too.
    if (needs.length === 1) return [{ name, sure: 'possible', found: found.map(hex), missing, changed: [], pc }];
    return [{ name, sure: 'likely', found: found.map(hex), missing, changed: [], ...compareRun(name, null), pc }];
  });
}

// ---- Tables in memory

const PIECE = 32; // Bytes that are looked for to find a table; a changed one is found by its other pieces
const ENCODED = {
  4: (values) => Buffer.from(Uint32Array.from(values).buffer),
  1: (values) => Buffer.from(values),
};
// Numbers of 64 bits stand with their lower half first.
const swapped = (values) => values.map((_, n) => values[n ^ 1]);
const inMemory = TABLES.map((table) => ({
  name: / table|S-box/.test(table.name) ? table.name : `${table.name} table`,
  size: table.name.includes('S-box') ? 1 : 4,
  valuesIn: () => (table.name === 'SHA-512' ? swapped(valuesOf(table)) : valuesOf(table)),
}));
const TEXTS = [
  ['base64 alphabet', 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'],
  ['base64 alphabet for addresses', 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'],
  ['base58 alphabet', '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'],
  ['ChaCha or Salsa20 start', 'expand 32-byte k'],
];
// [{ name, address, at: byte in the module, sure, changed }]
export function tablesInMemory(memory) {
  const out = [];
  for (const { from, bytes, at: start } of memory.parts) {
    const whole = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
    for (const [name, text] of TEXTS) {
      const at = whole.indexOf(text, 0, 'latin1');
      if (at >= 0) out.push({ name, address: from + at, at: start + at, sure: 'strong', changed: [] });
    }
    for (const { name, size, valuesIn } of inMemory) {
      const values = valuesIn();
      const wanted = ENCODED[size](values);
      const isOther = (n, at) =>
        whole.compare(wanted, n * size, (n + 1) * size, at + n * size, at + (n + 1) * size) !== 0;
      const places = new Set();
      for (let piece = 0; piece + PIECE <= wanted.length; piece += PIECE) {
        const part = wanted.subarray(piece, piece + PIECE);
        for (let n = whole.indexOf(part); n >= 0; n = whole.indexOf(part, n + 1)) places.add(n - piece);
      }
      for (const at of places) {
        if (at < 0 || at + wanted.length > whole.length) continue;
        const wrong = [...values.keys()].filter((n) => isOther(n, at));
        if (wrong.length > values.length / 4) continue;
        const changed = wrong.map((n) => ({
          entry: n,
          expected: `0x${values[n].toString(16)}`,
          is: `0x${whole.readUIntLE(at + n * size, size).toString(16)}`,
        }));
        out.push({ name, address: from + at, at: start + at, sure: wrong.length ? 'likely' : 'strong', changed });
      }
    }
  }
  // The first 64 upper halves of SHA-512 are the table of SHA-256.
  return out.filter((t) => !(t.name === 'SHA-256 table' && out.some((o) => o.name.startsWith('SHA-512') && o.address === t.address))); // prettier-ignore
}

// ---- Libraries

// What a library leaves in the texts of a program: { name, version } from what stands around.
const TRACES = [
  [/registry[/\\]src[/\\][^/\\]+[/\\]([a-z\d_-]+?)-(\d+\.\d+\.\d+[\w.+-]*)[/\\]/g, (m) => [m[1], m[2]]],
  [/\/rustc\/([\da-f]{8})[\da-f]{32}\/library\/(\w+)\//g, (m) => [`Rust ${m[2]}`, m[1]]],
  [/(?:in|de)flate (\d[\w.]+) Copyright/g, (m) => ['zlib', m[1]]],
  [/\bOpenSSL (\d+\.\d+\.\d+\w*)/g, (m) => ['OpenSSL', m[1]]],
  [/\blibpng (?:version )?(\d+\.\d+\.\d+)/g, (m) => ['libpng', m[1]]],
  [/SQLite format 3/g, () => ['SQLite', null]],
  [/\bgo(1\.\d+(?:\.\d+)?)\b/g, (m) => ['Go', m[1]]],
  [/\bLua (5\.\d+\.?\d*)\b/g, (m) => ['Lua', m[1]]],
  [/Lavc(\d+\.\d+\.\d+)/g, (m) => ['libavcodec', m[1]]],
  [/std::bad_alloc|St9bad_alloc/g, () => ['the C++ standard library', null]],
];
// [{ name, version, at: byte in the module, why }]
export function librariesIn(m) {
  const found = new Map();
  for (const d of m.data) {
    const text = Buffer.from(d.bytes).toString('latin1');
    for (const [pattern, read] of TRACES) {
      for (const match of text.matchAll(pattern)) {
        const [name, version] = read(match);
        const key = `${name} ${version}`;
        if (!found.has(key)) found.set(key, { name, version, at: d.at + match.index, why: 'a text in its memory' });
      }
    }
  }
  return [...found.values()];
}

// { algorithms: [{ name, sure, found, missing, changed, at, function }], tables: [{ ..., functions: that name it }],
//   libraries, unread: functions with no readable form, where only constants of 64 bits were looked for }
export function knownIn(m, memory = new Memory(m)) {
  const algorithms = [];
  const named = new Map(); // Address -> functions with this number in them
  let unread = 0;
  const tables = tablesInMemory(memory);
  const addresses = new Set(tables.map((t) => t.address));
  const formulas = [];
  for (const f of m.functions) {
    if (f.import) continue;
    const code = readBody(m, f);
    for (const i of code) {
      const places = i.op === 'i32.const' ? [i.value >>> 0] : i.offset ? [i.offset] : [];
      for (const n of places) if (addresses.has(n)) named.set(n, (named.get(n) ?? new Set()).add(f.index));
    }
    algorithms.push(...wideIn(code).map((a) => ({ ...a, in: f.index })));
    if (!mayHold(code)) continue;
    try {
      formulas.push({ name: f.index, blocks: blocksOf(liftFunction(m, f)) });
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      unread++;
    }
  }
  algorithms.push(...algorithmsIn(formulas));
  return {
    algorithms: algorithms.map(({ pc, in: index, ...a }) => ({ ...a, at: pc, function: index })),
    tables: tables.map((t) => ({ ...t, functions: [...(named.get(t.address) ?? [])] })),
    libraries: librariesIn(m),
    unread,
  };
}
// Only functions with a constant that some algorithm has are looked at. Algorithms that are nothing but small numbers,
// such as `* 31`, are left out for a module: every program that was compiled has them.
const SMALL = 0xffff;
const TELLING = new Set();
const collect = (x) => {
  if (typeof x === 'number' && Math.abs(x) >= SMALL) TELLING.add(x | 0).add(-x | 0);
  else if (x && typeof x === 'object') Object.values(x).forEach(collect);
};
collect([KNOWN, FAMILIES.map(({ start, members }) => [start, members])]);
const mayHold = (code) =>
  code.some((i) => (i.op === 'i32.const' && TELLING.has(i.value)) || (i.op === 'i64.const' && hasTelling(i.value)));
const hasTelling = (v) => TELLING.has(Number(BigInt.asIntN(32, v))) || TELLING.has(Number(BigInt.asIntN(32, v >> 32n)));
