// Runs the readable form of a module the way WebAssembly.Instance runs its bytes: the same imports go in, the same
// exports come out. This is how the readable form is compared with the engine.
import { signatureOf } from './wasm-names.js';
import { ReadableModule, runtime } from './wasm-readable.js';
import { Unreadable } from './wasm-tree.js';

// What JavaScript gives becomes a value of the type, as at every border of WebAssembly.
const COERCED = {
  i32: (x) => x | 0,
  i64: (x) => BigInt.asIntN(64, BigInt(x)),
  f32: (x) => Math.fround(x),
  f64: (x) => Number(x),
};
// Functions go from module to module, and call_indirect asks for their signature.
const signatures = new WeakMap();
const coerced = (type, x) => (COERCED[type] ? COERCED[type](x) : (x ?? null));

export function instantiateReadable(m, imports = {}, { tick = () => {}, readable = new ReadableModule(m) } = {}) {
  if ([...m.memories, ...m.tables].some((x) => x.isWide)) throw new Unreadable('Addresses of 64 bits');
  const from = ({ import: i }) => imports[i.module]?.[i.name];
  const outer = (f) => {
    const { params, results } = f;
    const target = from(f);
    if (typeof target !== 'function') throw new WebAssembly.LinkError(`${f.import.module}.${f.import.name}`);
    return (...given) => {
      const out = target(...given.slice(0, params.length));
      if (results.length > 1) return [...out].map((x, n) => coerced(results[n], x));
      return results.length ? coerced(results[0], out) : undefined;
    };
  };
  const memories = m.memories.map((x) => {
    if (x.import) return from(x);
    return new WebAssembly.Memory({
      initial: x.least,
      ...(x.most !== null && { maximum: x.most }),
      shared: x.isShared,
    });
  });
  const tables = m.tables.map((t) => {
    const given = t.import && from(t);
    return given?.items ? given : { items: new Array(t.least).fill(null), most: t.most };
  });
  const data = m.data.map((d) => Uint8Array.from(d.bytes));
  const elements = m.elements.map(() => []);
  const words = runtime({ memories, tables, data, elements, signatures });
  const outside = {
    functions: Object.fromEntries(m.functions.filter((f) => f.import).map((f) => [f.index, outer(f)])),
    globals: m.globals.map((g) => {
      if (!g.import) return null;
      const given = from(g);
      if (g.changes) return given;
      return given !== null && typeof given === 'object' && 'value' in given ? given.value : given;
    }),
  };
  const program = new Function('imports', 'words', 'tick', 'late', `${readable.script()}`);
  const made = program(outside, words, tick);

  const constant = (instructions, type) => {
    const [only, ...more] = instructions;
    if (more.length) return calculated(instructions, made);
    if (only.op === 'ref.func') return made.functions[only.index];
    if (only.op === 'ref.null') return null;
    return only.op === 'global.get' ? made.globals[only.index].value : coerced(type, only.value);
  };
  for (const [n, t] of m.tables.entries()) if (t.first) tables[n].items.fill(constant(t.first, t.type));
  for (const e of m.elements) elements[e.index] = e.values.map((v) => constant(v, e.type));
  for (const e of m.elements) {
    if (e.use === 'active') words.table(e.table).init(e.index, constant(e.offset, 'i32'), 0, e.values.length);
    if (e.use !== 'passive') elements[e.index] = [];
  }
  for (const d of m.data) {
    if (d.use !== 'active') continue;
    words.memory(d.memory).memory_init(d.index, constant(d.offset, 'i32'), 0, d.size);
    words.drop_data(d.index);
  }
  const called = new Map();
  const call = (index) => {
    if (called.has(index)) return called.get(index);
    const f = m.functions[index];
    const reached = (...given) => made.functions[index](...f.params.map((t, n) => coerced(t, given[n])));
    signatures.set(reached, signatureOf(f));
    called.set(index, reached);
    return reached;
  };
  if (m.start !== null) call(m.start)();
  const reach = { function: call, memory: (n) => memories[n], table: (n) => tables[n], global: (n) => made.globals[n] };
  const exports = Object.fromEntries(m.exports.map((e) => [e.name, reach[e.kind]?.(e.index)]));
  return { exports, call, memories, tables, globals: made.globals, readable };
}
// Constants can be sums since version 3 of WebAssembly.
function calculated(instructions, { globals }) {
  const stack = [];
  for (const i of instructions) {
    if (!/^(global\.get|i\d\d\.(const|add|sub|mul))$/.test(i.op)) throw new Unreadable(`${i.op} before the start`);
    if (i.op === 'global.get') stack.push(globals[i.index].value);
    else if (i.op.endsWith('.const')) stack.push(i.value);
    else {
      const [b, a] = [stack.pop(), stack.pop()];
      const does = i.op.slice(4);
      const cut = i.op.startsWith('i32') ? (x) => Number(BigInt.asIntN(32, x)) : (x) => BigInt.asIntN(64, x);
      const [x, y] = [BigInt(a), BigInt(b)];
      stack.push(cut(does === 'add' ? x + y : does === 'sub' ? x - y : x * y));
    }
  }
  return stack[0];
}
