// Programs that lie in the bytes of a buffer and are read through a DataView, or that a regular expression takes out of
// a text piece by piece.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// r1 = 7; do { r1 = (r1 ^ x) * 31; x = x + 3; r2-- } while (r2); return r1
const PROGRAM = [1, 7, 2, 1, 3, 1, 3, 0, 4, 1, 31, 5, 2, 1, 3, 0, 1, 3, 6, 2, 0, 3, 2, 1, 99, 6, 2, 2, 3, 2, 7, 4, 8];
const vm = (setup, read, x = 5) => `(function (x) {
  ${setup}
  const S = [], R = [x, 0, 6];
  let p = 0, on = true, out;
  const next = () => { const n = p++; return ${read}; };
  const H = [,
    () => { const v = next(); S.push(v === 99 ? -1 : v); },
    () => { R[next()] = S.pop(); },
    () => { S.push(R[next()]); },
    () => { S.push(S.pop() ^ S.pop()); },
    () => { S.push(Math.imul(S.pop(), S.pop())); },
    () => { S.push(S.pop() + S.pop() | 0); },
    () => { const to = next(); if (S.pop()) p = to; },
    () => { out = R[1]; on = false; },
  ];
  while (on) H[next()]();
  return out;
})(${x})`;
const readingFor = async (script) => {
  const choice = await chooseVm((await traceOf(script))[0], resultOf);
  const { lifted, explained } = choice.chosen ?? {};
  return { choice, ...readingOf(choice), code: lifted && decompile(lifted, explained).code };
};

// The numbers as bytes, `size` for each, and `add` more so that every byte of a number counts.
const view = (size, little, add = 0) => {
  const bytes = PROGRAM.flatMap((n) => {
    const all = Array.from({ length: size }, (_, k) => ((n + add) >>> (8 * k)) & 255);
    return little ? all : all.reverse();
  });
  return `const T = new DataView(Uint8Array.from([${bytes}]).buffer);`;
};
const hex = PROGRAM.map((n) => n.toString(16).padStart(2, '0'));
const FAR = 0x12345600;
const FORMS = {
  getUint8: [view(1), 'T.getUint8(n)'],
  getInt8: [view(1), 'T.getInt8(n)'],
  'getUint8 with a mask': [view(1, true, 90), 'T.getUint8(n) - 90'],
  'getUint16, the high byte first': [view(2, false, 0x1200), 'T.getUint16(n * 2) - 0x1200'],
  'getUint16, the low byte first': [view(2, true, 0x1200), 'T.getUint16(n * 2, true) - 0x1200'],
  'getInt16 below zero': [view(2, true, -300), 'T.getInt16(n * 2, true) + 300'],
  'getInt32, the high byte first': [view(4, false, FAR), `T.getInt32(n * 4) - ${FAR}`],
  'getInt32, the low byte first': [view(4, true, FAR), `T.getInt32(n << 2, true) - ${FAR}`],
  'getInt32 below zero': [view(4, true, -FAR), `T.getInt32(n * 4, true) + ${FAR}`],
  'getUint32 above 2 ** 31': [view(4, true, -FAR), `T.getUint32(n * 4, true) - ${2 ** 32 - FAR}`],
  'exec() with lastIndex': [
    `const T = '${hex.join(' ')} ', E = /([0-9a-f]+) /g;`,
    '(E.lastIndex = n * 3, parseInt(E.exec(T)[1], 16))',
  ],
  'exec() of a sticky expression': [
    `const T = '${hex.join('')}', E = /../y;`,
    '(E.lastIndex = n * 2, parseInt(E.exec(T)[0], 16))',
  ],
  'a view behind a header': [
    `const T = new DataView(Uint8Array.from([9, 9, 9, ${PROGRAM}]).buffer, 3);`,
    'T.getUint8(n)',
  ],
  'a view that is filled first': [
    `const T = new DataView(new ArrayBuffer(${PROGRAM.length})); [${PROGRAM}].forEach((b, i) => T.setUint8(i, b));`,
    'T.getUint8(n)',
  ],
  'the order of the bytes in a variable': [
    `${view(2, true, 0x1200)} const isLittle = true;`,
    'T.getUint16(n * 2, isLittle) - 0x1200',
  ],
  'two bytes put together by the script': [view(2, false), '(T.getUint8(n * 2) << 8 | T.getUint8(n * 2 + 1))'],
  'new RegExp()': [
    `const T = '${hex.join(' ')} ', E = new RegExp('([0-9a-f]+) ', 'g');`,
    "(E.lastIndex = n * 3, Number('0x' + E.exec(T)[1]))",
  ],
  'a group with a name': [
    `const T = '${hex.join('-')}-', E = /(?<n>[0-9a-f]{2})-/g;`,
    '(E.lastIndex = n * 3, parseInt(E.exec(T).groups.n, 16))',
  ],
  'match() with a sticky expression': [
    `const T = '${hex.join('')}', E = /../y;`,
    '(E.lastIndex = n * 2, parseInt(T.match(E)[0], 16))',
  ],
};
for (const [name, [setup, read]] of Object.entries(FORMS))
  test(`found and checked: ${name}`, { skip }, async () => {
    const { state, why, code } = await readingFor(vm(setup, read));
    assert.equal(state, 'checked', why.join('; '));
    // Nothing of how the program is read stays in it.
    assert.doesNotMatch(code, /stopped|unexplained|get(Ui|I)nt|exec/, code);
    assert.ok(code.split('\n').length <= 13, code);
  });

// The VM works on bytes itself: its memory is a DataView, and what it writes is read through another view as well.
const OPS = [1, 0, 0, 4, 0, 2, 0, 3, 4, 3, 3, 3, 4, 3, 5, 0, 1, 5, 0, 0, 6, 1, 0, 4, 1, 7, 1];
const onBytes = (x) => `(function (x) {
  const c = [${OPS}], buffer = new ArrayBuffer(16), V = new DataView(buffer), B = new Uint8Array(buffer), r = [x, 0];
  let p = 0;
  while (true) switch (c[p++]) {
    case 1: V.setUint8(c[p++], r[c[p++]]); break;
    case 2: V.setInt32(c[p++], r[0] * 77 + c[p++]); break;
    case 3: B[c[p++]] ^= 85; break;
    case 4: r[1] = r[1] * 31 + V.getUint8(c[p++]) | 0; break;
    case 5: r[1] += V.getInt16(c[p++], c[p++] === 1); break;
    case 6: V.setUint8(c[p++], r[c[p++]]); r[1] ^= V.getUint8(1); break;
    case 7: return r[c[p++]];
  }
})(${x})`;
// A search whose answer nobody uses still moves lastIndex.
for (const [name, search] of [
  ['test()', 'E.test(T)'],
  ['exec(...list)', 'E.exec(...L)'],
])
  test(`a search in between is not left out in silence: ${name}`, { skip }, async () => {
    // Each number stands there twice, and the search in between goes on to the second one.
    const setup = `const T = '${hex.flatMap((h) => [h, h]).join(' ')} ', E = /([0-9a-f]+) /g, L = [T];`;
    const read = `(E.lastIndex = n * 6, ${search}, parseInt(E.exec(T)[1], 16))`;
    const { state, code } = await readingFor(vm(setup, read));
    assert.notEqual(state, 'checked', code);
  });

test('bytes that the VM works on are read when it reads them', { skip }, async () => {
  const { choice, state, why, code } = await readingFor(onBytes(5));
  assert.ok(choice.chosen, why.join('; '));
  assert.equal(state, 'open', why.join('; ')); // The recording does not say what setUint8() wrote
  assert.match(code, /setInt32\(0, .*\);\n.*getUint8\(3\)/, code);
});
