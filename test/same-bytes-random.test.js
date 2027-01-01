// One instruction that reads and writes four views of the same bytes, made at random. What is decompiled from one
// recording has to give what the script gives, for other inputs too, or has to say that it does not know.
// C1_SEED=<n> begins with another program, C1_COUNT=<n> makes so many.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { skip } from './hook.js';
import { KINDS } from './one-instruction.js';

const COUNT = Number(process.env.C1_COUNT ?? 60);
const SEED = Number(process.env.C1_SEED ?? 1);
const VIEWS = `const words = new Uint32Array(2), bytes = new Uint8Array(words.buffer),
  tail = new Uint16Array(words.buffer, 4), view = new DataView(words.buffer);`;
// The first is recorded.
const INPUTS = [
  [6, 11],
  [300, 2],
  [1, 77],
];
// Each of these gave something else once.
const KNOWN = [
  "let s = '', n = 1; n = y; words[0] = n; view.setUint16(1, y, false); s += ',' + bytes.join(); bytes[6] = n; view.setUint16(3, y * 78, true); for (let i = 0; i < 3; i++) { s += ',' + bytes[5]; tail[1] = n; } r[t] = s + '/' + words.join();",
  "let s = '', n = 1; n = 568; n = 650; for (let i = 0; i < 3; i++) { n = bytes[y & 7] + 234; tail[1] = y * 612; } s += ',' + bytes[y & 7]; r[t] = s + '/' + words.join();",
  "let s = '', n = 1; s += ',' + bytes[1]; bytes[y & 3] = y * 101; if (bytes[2] > 10) { s += ',' + words[0]; } else { bytes[y & 3] = n; } bytes[y & 3] = view.getUint16(1, true) + 299; tail[1] = view.getUint8(2) + 129; view.setUint16(0, y, true); r[t] = s + '/' + words.join();",
  "let s = '', n = 1; for (let i = 0; i < 3; i++) { bytes[y & 3] = 399; words[0] = y * 8; } tail[0] = bytes[2] + 294; s += ',' + tail[0]; bytes[2] = y; for (let i = 0; i < 3; i++) { bytes[y & 3] = 629; view.setUint16(2, n, true); } r[t] = s + '/' + words.join();",
  "let s = '', n = 1; n = view.getUint8(0) + 90; for (let i = 0; i < 3; i++) { bytes[y & 3] = n; words[1] = n; } s += ',' + tail[1]; view.setUint16(4, 68, false); for (let i = 0; i < 3; i++) { s += ',' + words[0]; s += n; } s += ',' + bytes[y & 7]; view.setUint16(0, words[1] + 112, true); r[t] = s + '/' + words.join();",
  "let s = '', n = 1; bytes[1] = n; bytes[y & 3] = y * 89; view.setUint16(4, y, false); s += ',' + bytes[y & 7]; tail[1] = n; r[t] = s + '/' + words.join();",
  "let s = '', n = 1; bytes[y & 3] = y * 330; bytes[y & 3] = n; if (bytes[6] > 35) { s += y; } else { s += n; } bytes[2] = y * 670; tail[0] = bytes[1] + 212; r[t] = s + '/' + words.join();",
  "let s = '', n = 1; for (let i = 0; i < 3; i++) { s += n; s += ',' + bytes.join(); } tail[1] = n; n = y * 802; r[t] = s + '/' + words.join();",
  "let s = '', n = 1; bytes[y & 3] = 233; bytes[2] = bytes[y & 7] + 43; n = view.getUint8(2) + 238; n = n; bytes[y & 3] = tail[0] + 233; view.setUint16(0, view.getUint16(4, true) + 251, false); s += ',' + words[1]; r[t] = s + '/' + words.join();",
  "let s = '', n = 1; view.setUint16(3, y, false); if (bytes[5] > 23) { s += n; } else { bytes[6] = n; } view.setUint16(0, bytes[y & 7] + 69, true); bytes[y & 3] = y * 17; r[t] = s + '/' + words.join();",
  "let s = '', n = 1; bytes[1] = y * 884; bytes[6] = y; bytes[y & 3] = y; if (bytes[0] > 21) { s += n; } else { s += ',' + bytes[y & 7]; } r[t] = s + '/' + words.join();",
  "let s = '', n = 1; bytes[1] = view.getUint16(5, false) + 52; bytes[2] = n; bytes[y & 3] = y; view.setUint16(6, y, false); s += ',' + bytes[y & 7]; r[t] = s + '/' + words.join();",
  "let s = '', n = 1; bytes[y & 3] = y; if (bytes[5] > 28) { s += ',' + tail[0]; } else { tail[1] = n; } words[1] = bytes[y & 7] + 161; s += ',' + view.getUint8(7); view.setUint16(1, words[1] + 273, true); words[1] = tail[1] + 265; bytes[5] = y; r[t] = s + '/' + words.join();",
  "let s = '', n = 1; words[0] = 294; bytes[y & 3] = y * 412; s += ',' + view.getUint16(5, false); bytes[3] = y; s += ',' + tail[0]; s += ',' + tail[1]; r[t] = s + '/' + words.join();",
  "let s = '', n = 1; bytes[y & 3] = y; n = y; s += ',' + bytes.join(); for (let i = 0; i < 3; i++) { s += n; view.setUint16(2, y, true); } s += ',' + bytes[4]; r[t] = s + '/' + words.join();",
];

function bodyOf(seed) {
  let state = seed * 7919 + 1;
  const any = (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
  const one = (...all) => all[any(all.length)]();
  const entry = () =>
    one(
      () => `words[${any(2)}]`,
      () => `bytes[${any(8)}]`,
      () => `tail[${any(2)}]`,
      () => 'bytes[y & 7]',
      () => `view.getUint16(${any(7)}, ${!any(2)})`,
      () => `view.getUint8(${any(8)})`,
    );
  const number = () =>
    one(
      () => 'y',
      () => 'n',
      () => String(any(700)),
      () => `y * ${1 + any(900)}`,
      () => `${entry()} + ${any(300)}`,
    );
  const line = (isInner) =>
    one(
      () => `words[${any(2)}] = ${number()};`,
      () => `bytes[${any(8)}] = ${number()};`,
      () => `tail[${any(2)}] = ${number()};`,
      () => `bytes[y & 3] = ${number()};`,
      () => `view.setUint16(${any(7)}, ${number()}, ${!any(2)});`,
      () => `n = ${number()};`,
      () => `s += ',' + ${entry()};`,
      () => `s += ',' + bytes.join();`,
      () => (isInner ? 's += n;' : `if (bytes[${any(8)}] > ${any(40)}) { ${line(true)} } else { ${line(true)} }`),
      () => (isInner ? 's += y;' : `for (let i = 0; i < 3; i++) { ${line(true)} ${line(true)} }`),
    );
  const lines = Array.from({ length: 3 + any(5) }, () => line(false));
  return `let s = '', n = 1; ${lines.join(' ')} r[t] = s + '/' + words.join();`;
}
const gives = (script) => {
  try {
    return runInNewContext(script);
  } catch (error) {
    return error.message;
  }
};

test('random instructions with views of the same bytes', { skip }, async (t) => {
  const counts = { right: 0, open: 0 };
  const made = Array.from({ length: COUNT }, (_, n) => bodyOf(SEED + n));
  for (const [n, body] of [...KNOWN, ...made].entries()) {
    const script = KINDS[['switch', 'handlers'][n % 2]](body, VIEWS);
    const source = (inputs) => `${script}([5, 12, 7, 30], ${inputs})`;
    const [records] = await traceOf(source(INPUTS[0]));
    const { code, params } = (await vmOf(records, { which: 1, runScript: null })).code(1);
    for (const inputs of INPUTS) {
      const of = {
        6: inputs[0],
        11: inputs[1],
        '<typed u32>': 'words',
        '<typed u8>': 'bytes',
        '<typed u16>': 'tail',
        '<object>': 'view',
        '<Array 3>': `[[5, 12, 7, 30], ${inputs}]`,
      };
      const now = gives(`function stopped(why) { throw new Error('OPEN ' + why); }
        function unexplained() { throw new Error('OPEN'); }
        ${VIEWS} (${code})(${params.map(({ value }) => of[value])})`);
      const isOpen = String(now).startsWith('OPEN');
      if (!isOpen) assert.equal(now, gives(source(inputs)), `${n}, for ${inputs}: ${body}\n${code}`);
      counts[isOpen ? 'open' : 'right']++;
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.right > 5 * counts.open, 'most of them are known');
});
