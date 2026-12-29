// The instructions of one function of a WebAssembly module, each with its bytes.
import { ByteReader } from './wasm-bytes.js';
import { numberOf, opOf, PREFIXES } from './wasm-opcodes.js';
import { heapType, valueType } from './wasm-types.js';

// What a block takes and gives: a number of a type, or one result, or nothing.
function blockType(r) {
  const b = r.bytes[r.at];
  if (b === 0x40) {
    r.byte();
    return { params: [], results: [] };
  }
  // A type of a value is a negative number of one byte, and references say more behind it.
  if (b >= 0x40 && b < 0x80) return { params: [], results: [valueType(r)] };
  return { type: Number(r.signed(33)) };
}
const HANDLERS = ['catch', 'catch_ref', 'catch_all', 'catch_all_ref'];
function handler(r) {
  const kind = HANDLERS[r.byte()] ?? r.fail('An unknown kind of catch', r.at - 1);
  return { kind, ...(!kind.startsWith('catch_all') && { tag: r.u32() }), depth: r.u32() };
}
// `offset` is added to the address without wrapping around. Bit 6 says that a memory other than the first follows.
function place(r) {
  const align = r.u32();
  const memory = align & 64 ? r.u32() : 0;
  return { align: align & 63, memory, offset: Number(r.u64()) };
}

const READ = {
  nothing: () => ({}),
  zero: (r) => {
    r.byte();
    return {};
  },
  block: (r) => blockType(r),
  handlers: (r) => ({ ...blockType(r), handlers: r.many(() => handler(r)) }),
  label: (r) => ({ depth: r.u32() }),
  labels: (r) => ({ depths: r.many(() => r.u32()), other: r.u32() }),
  function: (r) => ({ index: r.u32() }),
  local: (r) => ({ index: r.u32() }),
  global: (r) => ({ index: r.u32() }),
  tag: (r) => ({ index: r.u32() }),
  type: (r) => ({ type: r.u32() }),
  type2: (r) => ({ type2: r.u32() }),
  table: (r) => ({ table: r.u32() }),
  table2: (r) => ({ table2: r.u32() }),
  memory: (r) => ({ memory: r.u32() }),
  memory2: (r) => ({ memory2: r.u32() }),
  data: (r) => ({ data: r.u32() }),
  element: (r) => ({ element: r.u32() }),
  field: (r) => ({ field: r.u32() }),
  count: (r) => ({ count: r.u32() }),
  types: (r) => ({ types: r.many(() => valueType(r)) }),
  heap: (r) => ({ heap: heapType(r) }),
  cast: (r) => ({ flags: r.byte(), depth: r.u32(), heap: heapType(r), heap2: heapType(r) }),
  place,
  lane: (r) => ({ lane: r.byte() }),
  lanes: (r) => ({ lanes: [...r.take(16)] }),
  i32: (r) => ({ value: r.s32() }),
  i64: (r) => ({ value: r.s64() }),
  f32: (r) => ({ bits: r.view.getUint32(r.at, true), value: r.f32() }),
  f64: (r) => ({ bits: r.view.getBigUint64(r.at, true), value: r.f64() }),
  v128: (r) => ({ value: r.take(16).reduceRight((sum, b) => (sum << 8n) | BigInt(b), 0n) }),
};
const readers = new Map(); // `with` of an instruction -> the functions that read it
function readersOf(op) {
  if (!readers.has(op.with)) readers.set(op.with, op.with.split(' ').map((kind) => READ[kind])); // prettier-ignore
  return readers.get(op.with);
}

// { at, end, op: its name, code, and what follows it }
export function readInstruction(r) {
  const at = r.at;
  const first = r.byte();
  const code = PREFIXES.has(first) ? numberOf(first, r.u32()) : first;
  const op = opOf(code);
  if (!op) r.fail(`An unknown instruction 0x${code.toString(16)}`, at);
  const out = { at, end: 0, op: op.name, code };
  for (const read of readersOf(op)) Object.assign(out, read(r));
  out.end = r.at;
  return out;
}

const OPENS = new Set(['block', 'loop', 'if', 'try', 'try_table']);

// A short calculation that ends with its own `end`, such as the first value of a global.
export function readExpression(r) {
  const out = [];
  for (;;) {
    const i = readInstruction(r);
    if (i.op === 'end') return out;
    if (OPENS.has(i.op)) r.fail('A block in a constant', i.at);
    out.push(i);
  }
}

// All instructions of a function, with the `end` of the function as the last one.
export function readBody(m, f) {
  if (f.import) throw new Error(`Function ${f.index} is imported, so its code is not in this module`);
  const r = new ByteReader(m.bytes, f.at, f.end);
  const out = [];
  let depth = 1;
  while (depth) {
    const i = readInstruction(r);
    if (OPENS.has(i.op)) {
      depth++;
      if (i.type !== undefined) {
        const type = m.types[i.type];
        if (type?.kind !== 'function') r.fail('A block has no type of a function', i.at);
        Object.assign(i, { params: type.params, results: type.results });
      }
    }
    if (i.op === 'end' || i.op === 'delegate') depth--;
    out.push(i);
  }
  if (!r.done) r.fail('Bytes behind the end of a function');
  return out;
}
