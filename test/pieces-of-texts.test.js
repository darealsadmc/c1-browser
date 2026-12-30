// Programs in a text whose numbers are written with several letters each, such as two hex digits, and what is said
// about a text that the recording does not hold as a whole.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { mostReadText } from '../src/most-read.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// h = 1; for (i = 0; i !== 9; i++) h = Math.imul(h, 31) ^ x, by instructions of four numbers. Behind it stands what
// never runs.
const PROGRAM = [
  [1, 0, 1, 0],
  [1, 1, 0, 0],
  [1, 2, 31, 0],
  [1, 3, 1, 0],
  [2, 0, 0, 2],
  [3, 0, 0, 9],
  [4, 1, 1, 3],
  [5, 4, 1, 9],
  [6, 4, 16, 0],
  [7, 0, 0, 0],
].flat();
const expected = (x) => {
  let h = 1;
  for (let i = 0; i < 9; i++) h = Math.imul(h, 31) ^ x;
  return h;
};
const vm = (text, take) => (x) => `(function (x) {
  const FROM = 'ab'.length + 8, T = ${text}, C = (n) => ${take}, r = [0, 0, 0, 0, 0, 0, 0, 0, 0, x];
  let p = 0;
  while (true) {
    const at = p;
    p += 4;
    switch (C(at)) {
      case 1: r[C(at + 1)] = C(at + 2); break;
      case 2: r[C(at + 1)] = Math.imul(r[C(at + 2)], r[C(at + 3)]); break;
      case 3: r[C(at + 1)] = r[C(at + 2)] ^ r[C(at + 3)]; break;
      case 4: r[C(at + 1)] = r[C(at + 2)] + r[C(at + 3)] | 0; break;
      case 5: r[C(at + 1)] = r[C(at + 2)] !== C(at + 3); break;
      case 6: if (r[C(at + 1)]) p = C(at + 2); break;
      case 7: return r[C(at + 1)];
    }
  }
})(${x})`;
const written = (size, base, length) =>
  Array.from({ length: length }, (_, n) => (PROGRAM[n] ?? 0).toString(base).padStart(size, '0')).join('');
const quoted = JSON.stringify;
const made = (text) => `${quoted([...text].reverse().join(''))}.split('').reverse().join('')`;

// Letters for each number, its base, and how they are taken.
const WAYS = {
  'two hex digits, slice': [2, 16, 'parseInt(T.slice(n * 2, n * 2 + 2), 16)'],
  'two hex digits, substring': [2, 16, 'parseInt(T.substring(2 * n, 2 * n + 2), 16)'],
  'two hex digits, substr': [2, 16, 'parseInt(T.substr(n << 1, 2), 16)'],
  'two hex digits behind 0x': [2, 16, "+('0x' + T.slice(n * 2, (n + 1) * 2))"],
  'two hex digits, one after the other': [2, 16, 'parseInt(T[n * 2] + T[n * 2 + 1], 16)'],
  'three digits of base 36': [3, 36, 'parseInt(T.slice(n * 3, n * 3 + 3), 36)'],
  'ten bits': [10, 2, 'parseInt(T.slice(n * 10, n * 10 + 10), 2)'],
  'a borrowed function': [1, 32, 'parseInt(String.prototype.charAt.call(T, n), 32)'],
  'a borrowed slice': [2, 16, "parseInt(''.slice.call(T, n * 2, n * 2 + 2), 16)"],
};
// The same behind ten letters that are no part of the program.
const BEHIND = {
  'the head before the place': 'parseInt(T.slice(10 + n * 2, 12 + n * 2), 16)',
  'the head behind the place': 'parseInt(T.substring(n * 2 + 10, (n + 1) * 2 + 10), 16)',
  'the head in a variable': 'parseInt(T.slice(FROM + n * 2, FROM + 2 + n * 2), 16)',
  'the head in a variable, the next number': 'parseInt(T.slice(n * 2 + FROM, FROM + 2 * (1 + n)), 16)',
  'the head counted in numbers': 'parseInt(T.substr((5 + n) * 2, 2), 16)',
};
for (const [name, take] of Object.entries(BEHIND)) WAYS[name] = [2, 16, take, '#(head)#!!'];
for (const [name, [size, base, take, head = '']] of Object.entries(WAYS))
  test(`a program in pieces of a text is found: ${name}`, { skip }, async () => {
    for (const length of [PROGRAM.length, 2000]) {
      const script = vm(quoted(head + written(size, base, length)), take);
      const choice = await chooseVm((await traceOf(script(5)))[0], resultOf);
      const reading = readingOf(choice);
      assert.equal(reading.state, 'checked', `${length}: ${reading.why}`);
      assert.match(decompile(choice.chosen.lifted, choice.chosen.explained).code, /Math\.imul/);
      assert.match(reading.detail, new RegExp(String(expected(5))));
    }
  });

test('a function that the program picks itself is not taken for a read of its text', { skip }, async () => {
  // Which of the functions runs is a number of the program, and so is the place in the text.
  const script = (x) => `(function (x) {
    const F = [String.prototype.charCodeAt, String.prototype.codePointAt, String.prototype.indexOf];
    const C = [1, 0, 1, 1, 4, 1, 0, 2, 1, 1, 4, 2, 1, 0, 1, 2, 2, 4, 1, 1, 3], t = 'abcdef' + x;
    let p = 0, h = 7;
    while (true) switch (C[p++]) {
      case 1: h = Math.imul(h, 31) + F[C[p++]].call(t, h & 3) | 0; break;
      case 2: h = h ^ x; break;
      case 3: return h;
      case 4: h = h + 3 | 0; break;
    }
  })(${x})`;
  const { chosen } = await chooseVm((await traceOf(script(5)))[0], resultOf);
  const { code } = decompile(chosen.lifted, chosen.explained);
  assert.match(code, /r1\.call\(/, code);
  assert.doesNotMatch(code, /\.charCodeAt\(/, code);
});

// The recording holds the first 1024 characters of a text.
test('a text of which a part is missing is not asked for what the program is made of', { skip }, async () => {
  for (const first of [0, 1000, 1200]) {
    const text = '0'.repeat(first) + written(2, 16, 2000);
    const script = vm(made(text), `parseInt(T.slice(${first} + n * 2, ${first} + n * 2 + 2), 16)`);
    const { chosen, ...choice } = await chooseVm((await traceOf(script(5)))[0], resultOf);
    assert.equal(readingOf({ chosen, ...choice }).state, 'checked', `${first}`);
    const { code, params } = decompile(chosen.lifted, chosen.explained);
    assert.doesNotMatch(code, /parseInt|charCodeAt/, code);
    assert.equal(params.length, 1);
    const again = new Function(`return ${code}`)();
    for (const x of [5, 0, 1, -7, 123456, 0.5]) assert.equal(again(x), expected(x), `${first}, ${x}`);
  }
});

test(
  'a text of which a part is missing is named with its length if the input says what is read',
  { skip },
  async () => {
    const script = (x) => `(function (x) {
    const T = ${made(Array.from({ length: 2000 }, (_, n) => ((n * 37) & 255).toString(16).padStart(2, '0')).join(''))};
    const C = [1, 0, 1, 1, 2, 0, 1, 1, 2, 1, 2, 3], D = (n) => parseInt(T.slice(n * 2, n * 2 + 2), 16);
    let p = 0, h = 7, i = x;
    while (true) switch (C[p++]) {
      case 0: i = i + 3 | 0; break;
      case 1: h = Math.imul(h, 31) + D(1500 + (i & 63)) | 0; break;
      case 2: h = h ^ i; break;
      case 3: return h;
    }
  })(${x})`;
    const reading = readingOf(await chooseVm((await traceOf(script(5)))[0], resultOf));
    assert.equal(reading.state, 'open');
    assert.match(reading.why.join(), /a text of 4000 characters: the recording holds the first 1024/);
  },
);

test('a text that is read in pieces is named when no VM is found', { skip }, async () => {
  const text = quoted('0123456789'.repeat(300));
  const ways = ['t.slice(i, i + 2)', 't.substring(i, i + 40)', "''.substr.call(t, i, 3)", 't.charAt(i)'];
  for (const way of ways) {
    const [records] = await traceOf(
      `let n = 0; const t = ${text}; for (let i = 0; i < 900; i++) n += ${way}.length; n`,
    );
    assert.match(mostReadText(records), /text of 3000 characters \("0123456789\S* read 900 times at 900/, way);
  }
});
