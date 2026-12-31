// Code that makes something as large as a value says is not run with inputs that nobody recorded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { takesMemory } from '../src/takes-memory.js';
import { skip } from './hook.js';

const FOUND = [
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
test('what is as large as a value says is found in the text', () => {
  for (const code of FOUND) assert.ok(takesMemory('x', code), code);
  for (const code of NOT_FOUND) assert.ok(!takesMemory(code), code);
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
for (const [name, handler, state] of [
  // What it holds is still a constant in the program, see #274. The trial finds that.
  ['a buffer', BUFFER, /^(checked|differs)$/],
  ['a text', TEXT, /^checked$/],
])
  test(`a program that makes something as large as its input: ${name}`, { skip }, async () => {
    const ran = [];
    const [records] = await traceOf(script(handler));
    const reading = readingOf(
      await chooseVm(records, async (source, how) => {
        ran.push(source);
        return resultOf(source, how);
      }),
    );
    assert.match(reading.state, state, JSON.stringify(reading));
    if (reading.state === 'checked') assert.match(reading.why.join('\n'), /No number beyond 65535 was tried/);
    assert.ok(!ran.some((source) => source.includes('2147483647')), 'a large input was tried');
  });
