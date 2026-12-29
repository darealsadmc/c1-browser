// Reads a WebAssembly module: its types, functions, memories, data and names, each with its place in the bytes.
//
// All positions are bytes from the beginning of the module. V8 gives the same numbers as the column of a stack frame,
// and
// so do recordings, so a call that was recorded leads to its instruction.
import { ByteReader } from './wasm-bytes.js';
import { readExpression } from './wasm-body.js';
import { valueType } from './wasm-types.js';

const KINDS = ['function', 'table', 'memory', 'global', 'tag'];
const SECTIONS = [
  'custom',
  'type',
  'import',
  'function',
  'table',
  'memory',
  'global',
  'export',
  'start',
  'element',
  'code',
  'data',
  'data count',
  'tag',
];
const MOST_LOCALS = 50_000; // The limit of every browser

// Struct, array or function: what a type is made of.
const field = (r) => ({ type: valueType(r), changes: r.byte() === 1 });
function compositeType(r, kind) {
  if (kind === 0x60) {
    const params = r.many(() => valueType(r));
    return { kind: 'function', params, results: r.many(() => valueType(r)) };
  }
  if (kind === 0x5f) return { kind: 'struct', fields: r.many(() => field(r)) };
  if (kind === 0x5e) return { kind: 'array', fields: [field(r)] };
  return r.fail('An unknown kind of type', r.at - 1);
}
function subType(r, kind = r.byte()) {
  if (kind !== 0x50 && kind !== 0x4f) return compositeType(r, kind);
  const parents = r.many(() => r.u32());
  return { ...compositeType(r, r.byte()), parents, isFinal: kind === 0x4f };
}
function types(r) {
  const out = [];
  r.many(() => {
    const kind = r.byte();
    // Types that were written as one group are only equal to those of an equal group.
    if (kind === 0x4e) {
      const group = r.many(() => subType(r));
      out.push(...group.map((t) => (group.length > 1 ? { ...t, isGrouped: true } : t)));
    } else out.push(subType(r, kind));
  });
  return out;
}

// Functions are compared by the text of their signature. That is not enough for types that refer to others, that have
// parents, or that belong to a group.
export const isSpecial = (type) =>
  !!type.parents || !!type.isGrouped || [...type.params, ...type.results].some((t) => /\d\)$/.test(t));

function limits(r) {
  const flags = r.byte();
  const isWide = !!(flags & 4);
  const size = () => (isWide ? Number(r.u64()) : r.u32());
  const out = { least: size(), most: flags & 1 ? size() : null, isShared: !!(flags & 2), isWide };
  if (flags & 8) out.pageBits = r.u32();
  return out;
}
function tableType(r) {
  // A table can have a first value, which is an expression.
  const hasFirst = r.bytes[r.at] === 0x40;
  if (hasFirst) r.take(2);
  const type = valueType(r);
  return { type, ...limits(r), ...(hasFirst && { first: readExpression(r) }) };
}
const globalType = (r) => ({ type: valueType(r), changes: r.byte() === 1 });
function tagType(r) {
  r.byte();
  return { type: r.u32() };
}

function imports(r, m) {
  r.many(() => {
    const at = r.at;
    const from = { module: r.name(), name: r.name() };
    const kind = KINDS[r.byte()] ?? r.fail('An unknown kind of import', r.at - 1);
    const read = {
      function: () => ({ type: r.u32() }),
      table: tableType,
      memory: limits,
      global: globalType,
      tag: tagType,
    };
    const list = m[`${kind === 'memory' ? 'memorie' : kind}s`];
    list.push({ index: list.length, at, import: from, ...read[kind](r) });
  });
}

const FUNCTION_LISTS = 4; // Bit of a segment that holds expressions and not numbers of functions
function element(r, index) {
  const at = r.at;
  const flags = r.u32();
  const isActive = !(flags & 1);
  const table = isActive && flags & 2 ? r.u32() : 0;
  const offset = isActive ? readExpression(r) : null;
  const holdsExpressions = !!(flags & FUNCTION_LISTS);
  let type = 'funcref';
  if (flags & 3) {
    if (holdsExpressions) type = valueType(r);
    else r.byte();
  }
  const values = r.many(() => (holdsExpressions ? readExpression(r) : [{ op: 'ref.func', index: r.u32() }]));
  const use = isActive ? 'active' : flags & 2 ? 'declared' : 'passive';
  return { index, at, use, table, offset, type, values };
}
function dataSegment(r, index) {
  const flags = r.u32();
  const memory = flags === 2 ? r.u32() : 0;
  const offset = flags === 1 ? null : readExpression(r);
  const size = r.u32();
  const at = r.at;
  return { index, use: offset ? 'active' : 'passive', memory, offset, at, size, bytes: r.take(size) };
}

function body(r, f, isImported) {
  if (!f || isImported) r.fail('Code without a function');
  const size = r.u32();
  const from = r.at;
  const end = from + size;
  if (end > r.end) r.fail('A function is longer than its section');
  const inner = new ByteReader(r.bytes, from, end);
  let count = f.params.length;
  const locals = [];
  inner.many(() => {
    const n = inner.u32();
    count += n;
    if (count > MOST_LOCALS) inner.fail('Too many local variables');
    const type = valueType(inner);
    for (let i = 0; i < n; i++) locals.push(type);
  });
  Object.assign(f, { from, at: inner.at, end, locals });
  r.at = end;
}

// Names that a tool left for people: the "name" section, by kind and number.
const NAMED = {
  1: 'functions',
  4: 'types',
  5: 'tables',
  6: 'memories',
  7: 'globals',
  8: 'elements',
  9: 'data',
  11: 'tags',
};
function names(r, m) {
  while (!r.done) {
    const id = r.byte();
    const part = new ByteReader(r.bytes, 0, 0);
    const size = r.u32();
    part.at = r.at;
    part.end = Math.min(r.at + size, r.end);
    r.at = part.end;
    const list = () => new Map(part.many(() => [part.u32(), part.name(true)]));
    if (id === 0) m.names.module = part.name(true);
    else if (id === 2) m.names.locals = new Map(part.many(() => [part.u32(), list()]));
    else if (NAMED[id]) m.names[NAMED[id]] = list();
  }
}
// Which compiler and tools made it, if they said so: [{ field, name, version }]
function producers(r, m) {
  r.many(() => {
    const what = r.name(true);
    r.many(() => m.producers.push({ field: what, name: r.name(true), version: r.name(true) }));
  });
}
// What a tool added is read as far as it can be: an error in it says nothing about the program.
function custom(r, m, at) {
  const name = r.name(true);
  m.custom.push({ name, at, from: r.at, size: r.end - r.at });
  const read = { name: names, producers, sourceMappingURL: () => (m.sourceMap = r.name(true)) }[name];
  try {
    read?.(r, m);
  } catch (e) {
    m.problems.push(`section "${name}": ${e.message}`);
  }
}

export const isWasm = (bytes) =>
  bytes.length >= 8 && bytes[0] === 0 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d;

// `functions`: [{ index, type, params, results, import | from, at, end, locals }]: `from` is where its entry in the
// code
// section begins, `at` its first instruction. Bodies are read when they are needed, see wasm-body.js.
export function readModule(bytes) {
  if (!isWasm(bytes)) throw new Error('This is not a WebAssembly module');
  const r = new ByteReader(bytes);
  r.at = 4;
  if (r.byte() + r.byte() + r.byte() + r.byte() !== 1) r.fail('A component or another version of WebAssembly', 4);
  const m = {
    bytes,
    types: [],
    functions: [],
    tables: [],
    memories: [],
    globals: [],
    tags: [],
    exports: [],
    elements: [],
    data: [],
    start: null,
    names: {},
    producers: [],
    custom: [],
    sections: [],
    problems: [],
  };
  const add = (list, about) => list.push({ index: list.length, ...about });
  let imported = 0;
  while (!r.done) {
    const at = r.at;
    const id = r.byte();
    const size = r.u32();
    if (r.at + size > r.end) r.fail('A section is longer than the module', at);
    const s = new ByteReader(bytes, r.at, r.at + size);
    r.at = s.end;
    m.sections.push({ name: SECTIONS[id] ?? s.fail('An unknown section', at), id, at, from: s.at, end: s.end });
    if (id === 0) custom(s, m, at);
    if (id === 1) m.types = types(s);
    if (id === 2) {
      imports(s, m);
      imported = m.functions.length;
    }
    if (id === 3) s.many(() => add(m.functions, { type: s.u32() }));
    if (id === 4) s.many(() => add(m.tables, { at: s.at, ...tableType(s) }));
    if (id === 5) s.many(() => add(m.memories, { at: s.at, ...limits(s) }));
    if (id === 6) s.many(() => add(m.globals, { at: s.at, ...globalType(s), first: readExpression(s) }));
    if (id === 7) m.exports = s.many(() => ({ at: s.at, name: s.name(), kind: KINDS[s.byte()], index: s.u32() }));
    if (id === 8) m.start = s.u32();
    if (id === 9) m.elements = s.many((n) => element(s, n));
    if (id === 11) m.data = s.many((n) => dataSegment(s, n));
    if (id === 13) s.many(() => add(m.tags, { at: s.at, ...tagType(s) }));
    if (id === 10) {
      for (const f of m.functions) signature(m, f);
      s.many((n) => body(s, m.functions[imported + n], n + imported < imported));
    }
  }
  for (const f of m.functions) {
    if (!f.params) signature(m, f);
    if (!f.import && f.at === undefined) throw new Error(`Function ${f.index} has no code`);
  }
  return m;
}
function signature(m, f) {
  const type = m.types[f.type];
  if (type?.kind !== 'function') throw new Error(`Function ${f.index} has no type of a function`);
  f.params = type.params;
  f.results = type.results;
  f.isSpecial = isSpecial(type);
}
