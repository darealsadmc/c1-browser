// Types of values in a WebAssembly module, as short texts: i32, v128, funcref, (ref null 5).

const NUMBERS = { 0x7f: 'i32', 0x7e: 'i64', 0x7d: 'f32', 0x7c: 'f64', 0x7b: 'v128', 0x78: 'i8', 0x77: 'i16' };
const HEAPS = {
  0x74: 'noexn',
  0x73: 'nofunc',
  0x72: 'noextern',
  0x71: 'none',
  0x70: 'func',
  0x6f: 'extern',
  0x6e: 'any',
  0x6d: 'eq',
  0x6c: 'i31',
  0x6b: 'struct',
  0x6a: 'array',
  0x69: 'exn',
};

export function heapType(r) {
  const n = Number(r.signed(33));
  if (n >= 0) return String(n);
  return HEAPS[n + 128] ?? r.fail('An unknown kind of reference');
}
export function valueType(r) {
  const b = r.byte();
  if (NUMBERS[b]) return NUMBERS[b];
  if (b === 0x63) return `(ref null ${heapType(r)})`;
  if (b === 0x64) return `(ref ${heapType(r)})`;
  if (HEAPS[b]) return `${HEAPS[b]}ref`;
  return r.fail('An unknown type', r.at - 1);
}
