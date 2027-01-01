// Two typed arrays with the same bytes: an entry of one holds another number after a write to an entry of the other,
// whatever its index is. The decompiled program has to read and write them in the order of the VM.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { skip } from './hook.js';

// 1 k a: a word is written, 2 k a: a byte is written, 3 t k: a word is read, 4 t k: a byte is read, 5 t a b: both as
// one number, 6 a: the end
const script = (code) => `(function (x, y) {
  const c = [${code}], r = [x, y], words = new Uint32Array(2), bytes = new Uint8Array(words.buffer);
  let p = 0;
  for (;;) switch (c[p++]) {
    case 1: { const k = c[p++]; words[k] = r[c[p++]]; break; }
    case 2: { const k = c[p++]; bytes[k] = r[c[p++]]; break; }
    case 3: { const t = c[p++]; r[t] = words[c[p++]]; break; }
    case 4: { const t = c[p++]; r[t] = bytes[c[p++]]; break; }
    case 5: { const t = c[p++], a = r[c[p++]]; r[t] = a * 1000 + r[c[p++]]; break; }
    case 6: return r[c[p++]];
  }
})(4660, 777)`;
const END = [5, 4, 2, 3, 6, 4];
const PROGRAMS = {
  'a byte is read before its word is written': [1, 0, 0, 4, 2, 1, 1, 0, 1, 4, 3, 0],
  'a word is read before one of its bytes is written': [1, 0, 0, 3, 2, 0, 2, 1, 1, 3, 3, 0],
  'a byte of the second word is read before that is written': [1, 1, 0, 4, 2, 4, 1, 1, 1, 4, 3, 5],
  'a word is written and only a byte of it is read': [1, 1, 0, 1, 0, 1, 4, 2, 5, 4, 3, 1],
};

for (const [name, code] of Object.entries(PROGRAMS))
  test(name, { skip }, async () => {
    const source = script([...code, ...END]);
    const [records] = await traceOf(source);
    const { code: made, params } = (await vmOf(records, { which: 1, runScript: null })).code(1);
    const given = `((words) => ({ 4660: 4660, 777: 777, '<typed u32>': words, '<typed u8>': new Uint8Array(words.buffer) }))(
      new Uint32Array(2))`;
    const gives = `((of) => (${made})(${params.map(({ value }) => `of['${value}']`)}))(${given})`;
    assert.equal(runInNewContext(gives), runInNewContext(source), made);
  });
