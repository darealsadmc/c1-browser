// Runs one function of a WebAssembly module alone, as an experiment: chosen inputs and memory, nothing of the outside
// but the answers that were given for it, and an end. The engine runs the instructions of the module themselves.
import { answering } from './wasm-imports.js';
import { exportName, FUEL, limited, openModule } from './wasm-rewrite.js';

export const LIMITS = { steps: 100_000_000, pages: 1024 };
const PIECE = 4096; // Memory is compared in pieces of this size
const NEAR = 16; // Changes with fewer equal bytes between them are one
const MOST_CHANGES = 1000;
const MOST_CALLS = 1000;

// A value of a type from what a person writes: 12, -1, 0xff, 1.5, NaN, and $1 for what the first call before gave.
export function valueFor(type, text, before = []) {
  const [, number] = /^\$(\d+)$/.exec(text) ?? [];
  if (number) {
    if (!(number - 1 in before)) throw new Error(`There is no call ${text} before this one`);
    return valueFor(type, String([before[number - 1]].flat()[0]));
  }
  if (type === 'i32' || type === 'i64') {
    const [, minus, digits] = /^(-?)(\d+|0x[\da-f]+)n?$/i.exec(text) ?? [];
    if (!digits) throw new Error(`"${text}" is not a whole number`);
    const value = minus ? -BigInt(digits) : BigInt(digits);
    const bits = type === 'i32' ? 32 : 64;
    // Unsigned and signed are the same bits, everything else would silently become another number.
    if (value >= 1n << BigInt(bits) || value < -(1n << BigInt(bits - 1))) throw new Error(`${text} does not fit in ${type}`); // prettier-ignore
    return type === 'i32' ? Number(BigInt.asIntN(32, value)) : BigInt.asIntN(64, value);
  }
  if (type === 'f32' || type === 'f64') {
    const value = Number(text);
    if (!text || (Number.isNaN(value) && text !== 'NaN')) throw new Error(`"${text}" is not a number`);
    return value;
  }
  if (/ref/.test(type) && text === 'null') return null;
  throw new Error(`A value of the type ${type} cannot be given from outside${/ref/.test(type) ? ', only null' : ''}`);
}

function argumentsFor(f, texts, before) {
  if (texts.length !== f.params.length)
    throw new Error(
      `Function ${f.index} takes ${f.params.length} arguments (${f.params.join(', ')}), not ${texts.length}`,
    );
  return f.params.map((type, n) => valueFor(type, texts[n], before));
}

// Where a stack says that the module stopped, in functions and bytes of the original.
function placeIn(stack, places) {
  return [...stack.matchAll(/wasm-function\[(\d+)\]:0x([\da-f]+)/g)].map(([, index, at]) => {
    const now = parseInt(at, 16);
    const part = places.findLast((p) => p.now <= now);
    return { function: Number(index), at: part && now < part.now + part.size ? part.was + now - part.now : null };
  });
}

function changesBetween(before, after) {
  const out = [];
  let more = 0;
  const [a, b] = [Buffer.from(before), Buffer.from(after)];
  // A memory that grew had zeros there.
  const zeros = Buffer.alloc(PIECE);
  for (let at = 0; at < b.length; at += PIECE) {
    const now = b.subarray(at, at + PIECE);
    const was = at < a.length ? a.subarray(at, at + PIECE) : zeros;
    if (now.equals(was)) continue;
    for (let n = 0; n < PIECE; n++) {
      if (now[n] === was[n]) continue;
      const last = out.at(-1);
      if (last && at + n - last.end < NEAR) last.end = at + n + 1;
      else if (out.length < MOST_CHANGES) out.push({ from: at + n, end: at + n + 1 });
      else more++;
    }
  }
  const part = (bytes, { from, end }) => (from < bytes.length ? bytes.subarray(from, end) : Buffer.alloc(end - from));
  return { changes: out.map((c) => ({ ...c, before: part(a, c), after: part(b, c) })), more };
}

// `calls`: [{ index, args: texts }], one after the other on the same memory; what the last one does is told.
// `writes`: [{ memory, at: text, bytes }], put into memory right before the last call.
// `answers`: { 'module.name': [texts] }
// for imports, everything else gives 0. `isStarted`: whether the start function of the module runs first.
// Gives { value | trap | cut, steps, outside: calls of imports, memory, globals, stack }.
export function runFunction(
  m,
  { calls, writes = [], answers = {}, isStarted = false, steps = LIMITS.steps, pages = LIMITS.pages },
) {
  // prettier-ignore
  const big = m.memories.find((x) => x.least > pages);
  if (big) throw new Error(`Its memory begins with ${big.least} pages of 64 KB, and the limit is ${pages}`);
  const names = new Set(m.functions.filter((f) => f.import).map((f) => `${f.import.module}.${f.import.name}`));
  const wrong = Object.keys(answers).find((name) => !names.has(name));
  if (wrong) throw new Error(`The module imports no function ${wrong}`);
  for (const { index } of calls) if (!m.functions[index]) throw new Error(`There is no function ${index}`);
  const places = [];
  const compiled = new WebAssembly.Module(openModule(m, { pages, places }));
  let moreCalls = 0;
  const outside = [];
  const small = { ...m, memories: m.memories.map((x) => limited(x, pages)) };
  const outer = answering(small, (name, f) => {
    const values = f.results.map((type, n) => valueFor(type, answers[name]?.[n] ?? (/ref/.test(type) ? 'null' : '0')));
    const gives = values.length > 1 ? values : values[0];
    return (...args) => {
      outer.calls.length = 0; // Kept here with a limit
      if (outside.length < MOST_CALLS) outside.push({ function: f.index, name, args, gives });
      else moreCalls++;
      return gives;
    };
  });
  const { exports } = new WebAssembly.Instance(compiled, outer.imports);
  exports[FUEL].value = steps;
  const list = isStarted && m.start !== null ? [{ index: m.start, args: [], isStart: true }, ...calls] : calls;
  const given = [];
  const memories = () => m.memories.map((x) => exports[exportName('memory', x.index)].buffer);
  const globals = () => m.globals.map((g) => (g.type === 'v128' ? null : exports[exportName('global', g.index)].value));
  for (const [n, { index, args, isStart }] of list.entries()) {
    const isLast = n === list.length - 1;
    if (isLast) {
      for (const { memory = 0, at, bytes } of writes) {
        const start = valueFor('i32', at, given) >>> 0;
        const buffer = memories()[memory];
        if (!buffer) throw new Error(`The module has no memory ${memory}`);
        if (start + bytes.length > buffer.byteLength) throw new Error(`Address ${start} is outside of the memory of ${buffer.byteLength} bytes`); // prettier-ignore
        new Uint8Array(buffer).set(bytes, start);
      }
    }
    const values = argumentsFor(m.functions[index], args, given);
    const before = isLast ? { memories: memories().map((b) => b.slice(0)), globals: globals() } : null;
    const [stepsBefore, outsideBefore] = [exports[FUEL].value, outside.length];
    const end = callOf(() => exports[exportName('function', index)](...values), exports, places);
    if (!isLast) {
      if (!('value' in end)) return { ...end, failedBefore: isStart ? 'start' : n + 1 - (list.length - calls.length) };
      if (!isStart) given.push(end.value);
      continue;
    }
    const after = globals();
    return {
      ...end,
      steps: stepsBefore - exports[FUEL].value,
      outside: outside.slice(outsideBefore),
      moreCalls,
      memory: memories().map((now, k) => ({
        index: k,
        size: now.byteLength,
        ...changesBetween(before.memories[k], now),
      })),
      globals: after
        .map((now, index) => ({ index, before: before.globals[index], after: now }))
        .filter((g) => !Object.is(g.before, g.after)),
    };
  }
}
function callOf(call, exports, places) {
  try {
    return { value: call() };
  } catch (e) {
    if (exports[FUEL].value === 0) return { cut: 'steps', stack: placeIn(e.stack ?? '', places) };
    if (e instanceof RangeError) return { cut: 'depth', stack: placeIn(e.stack, places).slice(0, 3) };
    if (e instanceof WebAssembly.RuntimeError) return { trap: e.message, stack: placeIn(e.stack, places) };
    if (e instanceof WebAssembly.Exception) return { trap: 'an exception nobody caught', stack: [] };
    // A vector that goes to or comes from an import: JavaScript has no value for it.
    if (e instanceof TypeError) return { trap: `the outside cannot take part: ${e.message}`, stack: [] };
    throw e;
  }
}
