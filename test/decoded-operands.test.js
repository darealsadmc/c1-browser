// Handlers that decode an operand themselves: a number out of its bytes, or a text out of its letters and a key. The
// bytes stand in the program, so what comes out is a constant of it, whatever the handler does it with.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const HEAD = 12; // The last bytes of the key of a text, which are no part of it
const word = (s) => [s.length, ...[...s].map((c, i) => c.charCodeAt(0) ^ ((HEAD + i * 7) & 127))];
const bytes = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];

// Ways to read `size` bytes of the program and to make a number of them, the lowest first.
const NUMBERS = {
  'a list that is filled with push': `const all = []; for (let i = 0; i < 4; i++) all.push(c[p++]);
    let v = 0; for (let i = all.length - 1; i >= 0; i--) v = v * 256 + all[i]; return v;`,
  'a list of a known length': `const all = new Array(4); for (let i = 0; i < 4; i++) all[i] = c[p++];
    let v = 0; for (let i = 3; i >= 0; i--) v = v * 256 + all[i]; return v;`,
  'shifts, until no byte is left': `let v = 0, left = 4, at = 0;
    while (left--) { v = (v | c[p++] << at) >>> 0; at += 8; } return v;`,
  'a list that is taken apart from its end': `const all = []; do all[all.length] = c[p++]; while (all.length < 4);
    let v = 0; while (all.length) v = v * 256 + all.pop(); return v;`,
};
const TEXTS = {
  'letter by letter': `const n = c[p++]; let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(c[p++] ^ (${HEAD} + i * 7 & 127)); return s;`,
  'letters in a list': `const n = c[p++], all = []; for (let i = 0; i < n; i++) all.push(c[p++]);
    let s = ''; for (let i = 0; i < all.length; i++) s += String.fromCharCode(all[i] ^ (${HEAD} + i * 7 & 127)); return s;`,
};
// 0: a number, 1: a text, 2: the input, 3: add, 4: multiply, 5: xor, 6: a property, 7: end, 8: two values at once
const script = (number, text, code) => `(function (a) {
  const c = [${code}], s = []; let p = 0;
  const number = () => { ${number} }, text = () => { ${text} };
  for (;;) switch (c[p++]) {
    case 0: s[s.length] = number(); break;
    case 1: s[s.length] = text(); break;
    case 2: s[s.length] = a; break;
    case 3: { const y = s.pop(), x = s.pop(); s[s.length] = x + y | 0; break; }
    case 4: { const y = s.pop(), x = s.pop(); s[s.length] = Math.imul(x, y); break; }
    case 5: { const y = s.pop(), x = s.pop(); s[s.length] = x ^ y; break; }
    case 6: { const y = s.pop(), x = s.pop(); s[s.length] = x[y]; break; }
    case 7: return s.pop();
    case 8: s[s.length] = number(); s[s.length] = text(); break;
  }
})`;
const put = (n) => [0, ...bytes(n)];
// ((a + 70000) * 16777619 ^ 'decoded'.length) * 31 + 'another word'.length + ...
const CODE = [
  ...[2, ...put(70000), 3, ...put(16777619), 4],
  ...[1, ...word('decoded'), 1, ...word('length'), 6, 5],
  ...[...put(31), 4, 1, ...word('another word'), 1, ...word('length'), 6, 3],
  ...[8, ...bytes(258), ...word('xy'), 1, ...word('length'), 6, 4, 3, 7],
];
const OTHERS = [0, 1, 2, 9, 77, 1000, -5, 123456789];

async function read(source) {
  const choice = await chooseVm((await traceOf(`${source}(41)`))[0], resultOf);
  const { lifted, explained } = choice.chosen ?? assert.fail(JSON.stringify(readingOf(choice)));
  return { reading: readingOf(choice), made: decompile(lifted, explained) };
}
function answers({ code, params }, x) {
  const stop = (why) => {
    throw new Error(`stops: ${why}`);
  };
  const program = vm.runInThisContext(`(function (stopped, unexplained) { return ${code}; })`)(stop, stop);
  return program(...params.map(({ value }) => (value === 41 ? x : value?.what === 'Array' ? [] : value)));
}

for (const [how, number] of Object.entries(NUMBERS))
  for (const [letters, text] of Object.entries(TEXTS))
    test(`a number out of ${how}, a text out of ${letters}`, { skip }, async () => {
      const source = script(number, text, CODE);
      const { made, reading } = await read(source);
      assert.doesNotMatch(made.code, /unexplained|fromCharCode|stopped\(/, made.code);
      for (const x of OTHERS) assert.equal(answers(made, x), vm.runInThisContext(source)(x), made.code);
      assert.match(reading.state, /^(checked|fits|assumed)$/, JSON.stringify(reading));
    });
