// Code that makes something as large as a value says, and code that only looks like it. For both ways to find it.
export const FOUND = [
  'new ArrayBuffer(v)',
  'new SharedArrayBuffer(v >>> 0)',
  'new Uint8Array(f(1, 2) * v)',
  'new Uint8ClampedArray(v)',
  'new BigInt64Array(v)',
  'Array(v).fill(0)',
  'new WebAssembly.Memory({ initial: v })',
  'new Uint8Array(4); new Float64Array(v)',
  'new Uint8Array(1234567)',
  '"a".repeat(v)',
  't0.padEnd(v, " ")',
];
export const NOT_FOUND = [
  'new Uint8Array(32)',
  'new Uint32Array(0x100)',
  'new Uint8Array([1, 2, v])',
  'new Uint8Array(list.length)',
  'new Uint8Array()',
  'Array(v, 2)',
  'Array.isArray(v)',
  'isArray(v)',
  'new DataView(b)',
  't0.padStart(2, "0")',
  'repeat(v)',
];
