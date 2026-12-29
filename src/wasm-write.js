// Writes WebAssembly: small modules made here, and copies of a module with something changed.
import { nameBytes, u32Bytes } from './wasm-bytes.js';
import { opNamed, opOf, partsOf, widthOf } from './wasm-opcodes.js';

export const TYPE = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c, v128: 0x7b };
export const opBytes = (code) => {
  const [first, ...more] = partsOf(code);
  return [first, ...more.flatMap(u32Bytes)];
};
const op = (name) => opBytes(opNamed(name).code);
export const listBytes = (items) => [...u32Bytes(items.length), ...items.flat()];
export const sized = (bytes) => [...u32Bytes(bytes.length), ...bytes];
export const section = (id, bytes) => [id, ...sized(bytes)];
export const HEAD = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];

// A module with the function `f` that only does one instruction, for wasm-runtime.js. Vectors cannot go in or out of
// WebAssembly, so each becomes two numbers of 64 bits.
export function moduleFor({ code, takes, gives, hasPlace, lane, lanes }, isShared = false) {
  const flat = (types) => types.flatMap((t) => (t === 'v128' ? ['i64', 'i64'] : [t]));
  const get = (n) => [0x20, ...u32Bytes(n)];
  const params = flat(takes);
  const isVector = gives[0] === 'v128';
  let next = 0;
  const load = takes.flatMap((t) => {
    if (t !== 'v128') return get(next++);
    next += 2;
    return [...get(next - 2), ...op('i64x2.splat'), ...get(next - 1), ...op('i64x2.replace_lane'), 1];
  });
  const natural = hasPlace ? [alignment(code), 0] : [];
  const more = [...natural, ...(lane !== undefined ? [lane] : []), ...(lanes ?? [])];
  const local = params.length;
  const out = isVector
    ? [0x21, ...u32Bytes(local), ...[0, 1].flatMap((n) => [...get(local), ...op('i64x2.extract_lane'), n])]
    : [];
  const body = [...listBytes(isVector ? [[1, TYPE.v128]] : []), ...load, ...opBytes(code), ...more, ...out, 0x0b];
  const type = [0x60, ...listBytes(params.map((t) => [TYPE[t]])), ...listBytes(flat(gives).map((t) => [TYPE[t]]))];
  // A shared memory has to say how large it can become.
  const limits = isShared ? [3, 0, ...u32Bytes(65536)] : [0, 0];
  const memory = [...nameBytes('m'), ...nameBytes('m'), 2, ...limits];
  return Uint8Array.from([
    ...HEAD,
    ...section(1, listBytes([type])),
    ...(hasPlace ? section(2, listBytes([memory])) : []),
    ...section(3, [1, 0]),
    ...section(7, listBytes([[...nameBytes('f'), 0, 0]])),
    ...section(10, listBytes([sized(body)])),
  ]);
}
// Threads want exactly the alignment of what they read, and none is right for all others.
const alignment = (code) => (/atomic/.test(opOf(code).name) ? Math.log2(widthOf(opOf(code).name)) : 0);
