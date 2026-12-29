// Code that makes something as large as a value says is not run with inputs that nobody recorded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { takesMemory } from '../src/takes-memory.js';
import { skip } from './hook.js';

const FOUND = {
  'new ArrayBuffer(v)': 'ArrayBuffer',
  'new SharedArrayBuffer(v >>> 0)': 'SharedArrayBuffer',
  'new Uint8Array(f(1, 2) * v)': 'Uint8Array',
  'new Uint8ClampedArray(v)': 'Uint8ClampedArray',
  'new BigInt64Array(v)': 'BigInt64Array',
  'Array(v).fill(0)': 'Array',
  'new WebAssembly.Memory({ initial: v })': 'Memory',
  'new Uint8Array(4); new Float64Array(v)': 'Float64Array',
  'new Uint8Array(1234567)': 'Uint8Array',
  '"a".repeat(v)': 'repeat',
  't0.padEnd(v, " ")': 'padEnd',
};
const NOT_FOUND = [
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
test('a buffer is told before something in the heap, whichever comes first', () => {
  assert.deepEqual(takesMemory('"a".repeat(v); new ArrayBuffer(v)'), { name: 'ArrayBuffer', isBuffer: true });
  assert.deepEqual(takesMemory('"a".repeat(v)', 'new Uint8Array(v)'), { name: 'Uint8Array', isBuffer: true });
  assert.deepEqual(takesMemory('"a".repeat(v)'), { name: 'repeat', isBuffer: false });
});

test('what is as large as a value says is found in the text', () => {
  for (const [code, name] of Object.entries(FOUND)) assert.equal(takesMemory(code)?.name, name, code);
  for (const code of NOT_FOUND) assert.equal(takesMemory(code), null, code);
});

const script = (handler) => `(function (x) {
  const c = [0, 1, 5, 2, 9, 1, 4, 2, 3, 3]; let p = 0, r = x;
  while (true) switch (c[p++]) {
    case 0: ${handler}; break;
    case 1: r = r * 3 + c[p++] | 0; break;
    case 2: r = r ^ c[p++]; break;
    case 3: return r;
  }
})(5)`;
const BUFFER = 'r = new ArrayBuffer(r).byteLength';
const TEXT = 'r = "ab".repeat(r).length';
for (const [name, handler, isLimited, state, said] of [
  ['a buffer, without a limit', BUFFER, false, /^fits$/, /as large as a value says, and nothing limits/],
  // What it holds is still a constant in the program, see #274. The trial finds that.
  ['a buffer, with a limit', BUFFER, true, /^(checked|differs)$/, null],
  ['a text, without a limit', TEXT, false, /^checked$/, /No number beyond 65535 was tried/],
])
  test(`a program that makes something as large as its input: ${name}`, { skip }, async () => {
    const ran = [];
    const [records] = await traceOf(script(handler));
    const reading = readingOf(
      await chooseVm(records, async (source, how = {}) => {
        ran.push(source);
        const text = await resultOf(source, how);
        how.isLimited = isLimited; // As if the test program had said so
        return text;
      }),
    );
    assert.match(reading.state, state, JSON.stringify(reading));
    if (said) assert.match(reading.why.join('\n'), said);
    assert.ok(!ran.some((source) => source.includes('2147483647')), 'a large input was tried');
    // What takes memory is tried without a limit only if it lies in the heap.
    if (!isLimited && handler === BUFFER) assert.ok(!ran.some((source) => source.includes('65535')));
  });
