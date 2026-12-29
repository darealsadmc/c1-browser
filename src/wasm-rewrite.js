// A copy of a WebAssembly module in which every function can be called alone and is stopped when it runs too long.
// The
// functions themselves keep their instructions; only a counter is put into them.
import { nameBytes, u32Bytes } from './wasm-bytes.js';
import { readBody } from './wasm-body.js';
import { listBytes, opBytes, section, sized, TYPE } from './wasm-write.js';
import { opNamed } from './wasm-opcodes.js';

export const FUEL = 'c1 fuel';
const PAGE = 65536;
const LETTER = { function: 'f', table: 't', memory: 'm', global: 'g', tag: 'x' };
const KINDS = Object.keys(LETTER);
export const exportName = (kind, index) => `${LETTER[kind]}${index}`;

const op = (name) => opBytes(opNamed(name).code);
const limits = ({ least, most, isShared }) => [
  (most !== null) | (isShared << 1),
  ...u32Bytes(least),
  ...(most !== null ? u32Bytes(most) : []),
];

// `most`: how many pages a memory may have. A memory that wanted more gets -1 when it grows, as on a small computer.
export function limited(memory, most) {
  const wanted = memory.most ?? PAGE;
  return { ...memory, most: Math.max(memory.least, Math.min(wanted, most)) };
}

// Bytes of the function with the counter: at its beginning and wherever a loop begins again. `more`: Map place -> bytes
// that are put there as well.
function counted(m, f, fuel, more) {
  const at = u32Bytes(fuel);
  const step = [
    ...[...op('global.get'), ...at, ...op('i32.eqz'), ...op('if'), 0x40, ...op('unreachable'), ...op('end')],
    ...[...op('global.get'), ...at, ...op('i32.const'), 1, ...op('i32.sub'), ...op('global.set'), ...at],
  ];
  const steps = new Set([f.at, ...readBody(m, f).flatMap((i) => (i.op === 'loop' ? [i.end] : []))]);
  const places = [...new Set([...steps, ...more.keys()])].sort((a, b) => a - b);
  const parts = [];
  let from = f.from;
  for (const place of places) {
    parts.push(m.bytes.subarray(from, place), steps.has(place) ? step : [], more.get(place) ?? []);
    from = place;
  }
  parts.push(m.bytes.subarray(from, f.end));
  const size = parts.reduce((sum, p) => sum + p.length, 0);
  return [u32Bytes(size), ...parts];
}
// `places` gets { now, was, size } for every stretch that was taken over from `bytes`.
function joined(parts, bytes, places) {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    if (p.buffer === bytes.buffer && p.length)
      places.push({ now: at, was: p.byteOffset - bytes.byteOffset, size: p.length });
    at += p.length;
  }
  return out;
}

// Everything is exported as f12, m0, g3 and t0, and the counter as FUEL. The module does not start by itself any more.
// `places`: a list that gets where the bytes of the original are now. `more(f)`: a Map from a place in a function to
// instructions that are put in front of it.
export function openModule(m, { pages = PAGE, places = [], more = () => new Map() } = {}) {
  const fuel = m.globals.length;
  const own = (list) => list.filter((x) => !x.import);
  const make = {
    memory: () => listBytes(own(m.memories).map((x) => limits(limited(x, pages)))),
    global: (s) => {
      const count = own(m.globals).length;
      const old = s ? [...m.bytes.subarray(s.from + u32Bytes(count).length, s.end)] : [];
      return [...u32Bytes(count + 1), ...old, TYPE.i32, 1, ...op('i32.const'), 0, ...op('end')];
    },
    export: () => {
      const lists = { function: m.functions, table: m.tables, memory: m.memories, global: m.globals };
      const all = Object.entries(lists).flatMap(([kind, list]) =>
        list.map((x) => [...nameBytes(exportName(kind, x.index)), KINDS.indexOf(kind), ...u32Bytes(x.index)]),
      );
      return listBytes([...all, [...nameBytes(FUEL), KINDS.indexOf('global'), ...u32Bytes(fuel)]]);
    },
  };
  const parts = [m.bytes.subarray(0, 8)];
  const missing = ['global', 'export'].filter((name) => !m.sections.some((s) => s.name === name));
  const ids = { global: 6, export: 7 };
  // Sections have a fixed order, in which tags stand behind memories and the count of data in front of the code.
  const orderOf = (id) => ({ 13: 5.5, 12: 9.5 })[id] ?? id;
  const addMissing = (before) => {
    while (missing.length && ids[missing[0]] < before) {
      const name = missing.shift();
      parts.push(section(ids[name], make[name]()));
    }
  };
  for (const s of m.sections) {
    if (s.id === 0) continue;
    addMissing(orderOf(s.id));
    if (s.name === 'start') continue;
    if (s.name === 'code') {
      const functions = own(m.functions);
      const bodies = functions.flatMap((f) => counted(m, f, fuel, more(f)));
      const count = u32Bytes(functions.length);
      parts.push([s.id, ...u32Bytes(bodies.reduce((sum, b) => sum + b.length, count.length))], count, ...bodies);
    } else if (make[s.name]) parts.push([s.id], sized(make[s.name](s)));
    else parts.push(m.bytes.subarray(s.at, s.end));
  }
  addMissing(Infinity);
  return joined(parts, m.bytes, places);
}
