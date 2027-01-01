// Two typed arrays with the same bytes: an entry of one holds another number after a write to an entry of the other,
// whatever its index is. The decompiled program has to read and write them in the order of the VM.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { skip } from './hook.js';
import { KINDS } from './one-instruction.js';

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

// The same inside one instruction: what it reads behind a write is what the write left there.
const VIEWS = `const words = new Uint32Array(2), bytes = new Uint8Array(words.buffer), tail = new Uint8Array(words.buffer, 4),
  view = new DataView(words.buffer), held = [words];`;
const INSIDE = {
  'a byte of the word that it wrote': 'words[0] = y * 259; r[t] = bytes[1];',
  'a word of which it wrote a byte': 'bytes[1] = y; r[t] = words[0];',
  'a word of which it wrote the other bytes': 'words[0] = y; bytes[1] = 7; r[t] = words[0];',
  'bytes at a calculated index': 'words[1] = y * 259; r[t] = bytes[4 + (y & 1)];',
  'a byte before the word is written again':
    'words[0] = y * 259; const was = bytes[1]; words[0] = y + 6; r[t] = was * 1000 + bytes[0];',
  'a byte in front of the write and behind it': 'const was = bytes[0]; words[0] = y + 6; r[t] = was * 1000 + bytes[0];',
  'the same place written three times':
    'words[0] = y; words[0] = bytes[0] + 1; words[0] = bytes[0] * 2; r[t] = bytes[0];',
  'a byte that it asks about': 'words[0] = y + 300; if (bytes[1] > 0) r[t] = bytes[0]; else r[t] = 9;',
  'bytes in a loop': 'let n = 0; for (let i = 0; i < 4; i++) { words[0] = y * (i + 1); n += bytes[0]; } r[t] = n;',
  'words and bytes in a loop':
    'for (let i = 0; i < 3; i++) { bytes[i] = y + i; words[1] = words[0] * 3; } r[t] = bytes.join();',
  'all bytes as a text': 'words[0] = y; r[t] = bytes.join();',
  'all bytes as a text, of a word that lies in a list': 'held[0][0] = y; r[t] = bytes.join();',
  'all bytes as a text before the next write': 'words[0] = y; const s = bytes.join(); words[0] = 1; r[t] = s;',
  'a byte of words that changed places': 'words[0] = y; words.reverse(); r[t] = bytes[4];',
  'a word of bytes that set() wrote': 'bytes.set([y, 2], 1); r[t] = words[0];',
  'a byte of a view that begins in the middle': 'words[1] = y * 259; r[t] = tail[1];',
  'a word written through such a view': 'tail[1] = y; r[t] = words[1];',
  'a byte of what a DataView wrote': 'view.setUint16(0, y); r[t] = bytes[1];',
  'a word of what a DataView wrote': 'view.setUint32(4, y * 259, true); r[t] = words[1];',
  'a word in a DataView, lower byte first': 'words[0] = y * 259; r[t] = view.getUint16(0, true);',
  'a word in a DataView, upper byte first': 'words[0] = y * 259; r[t] = view.getUint16(0);',
};
const INPUTS = [
  [6, 11],
  [300, 2],
  [1, 77],
];
for (const [name, body] of Object.entries(INSIDE))
  for (const [kind, made] of Object.entries(KINDS))
    test(`${name}, in one instruction, ${kind}`, { skip }, async () => {
      const source = (inputs) => `${made(body, VIEWS)}([5, 12, 7, 30], ${inputs})`;
      const [records] = await traceOf(source(INPUTS[0]));
      const { code, params } = (await vmOf(records, { which: 1, runScript: null })).code(1);
      const bytes = body.includes('tail') ? 'tail' : 'bytes';
      for (const [x, y] of INPUTS) {
        const given = {
          6: x,
          11: y,
          '<typed u32>': 'words',
          '<typed u8>': bytes,
          '<object>': 'view',
          '<Array 1>': 'held',
        };
        given['<Array 3>'] = `[[5, 12, 7, 30], ${x}, ${y}]`;
        const gives = `${VIEWS} (${code})(${params.map(({ value }) => given[value])})`;
        assert.equal(runInNewContext(gives), runInNewContext(source([x, y])), code);
      }
    });

test('a list without another view is not read back', { skip }, async () => {
  const own = 'const words = new Uint32Array(2);';
  const [records] = await traceOf(
    `${KINDS.switch('words[0] = y * 259; r[t] = words[0];', own)}([5, 12, 7, 30], 6, 11)`,
  );
  const { code } = (await vmOf(records, { which: 1, runScript: null })).code(1);
  assert.doesNotMatch(code.replace(/mem\d*\[0\] = /g, ''), /mem\d*\[0\]/);
});

// One list, and two names for one entry in the recording. For another input they are two entries.
const TWO_NAMES = {
  'an operand and a number': "r[t] = bytes[y & 7] + ',' + bytes[3]; bytes[6] = 1; bytes[3] = 2;",
  'a number and an operand': "r[t] = bytes[3] + ',' + bytes[y & 7]; bytes[6] = 1; bytes[3] = 2;",
};
for (const [name, body] of Object.entries(TWO_NAMES))
  test(`${name} that name one entry by chance`, { skip }, async () => {
    const source = (inputs) => `${KINDS.switch(body, 'const bytes = new Uint8Array(8);')}([5, 12, 7, 30], ${inputs})`;
    const [records] = await traceOf(source([11, 3]));
    const { code, params } = (await vmOf(records, { which: 1, runScript: null })).code(1);
    for (const [x, y] of [
      [11, 3],
      [6, 11],
      [1, 77],
    ]) {
      const given = { 11: x, 3: y, '<typed u8>': 'new Uint8Array(8)', '<Array 3>': `[[5, 12, 7, 30], ${x}, ${y}]` };
      const gives = `(${code})(${params.map(({ value }) => given[value])})`;
      assert.equal(runInNewContext(gives), runInNewContext(source([x, y])), code);
    }
  });
