// A program whose bytes are xored with a key that the script works out of its own texts before the VM begins. The key
// is no input, so the operands stand in the code as the numbers that they are.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const HASH = `function hash(s) { let h = 2166136261 | 0; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h | 0; }`;
const KEY = `function key(i, seed) { let x = seed ^ i + 0x9e3779b9 | 0; x = Math.imul(x ^ x >>> 16, 73244475); return (x ^ x >>> 16) & 255; }`;
const { hash, key } = vm.runInNewContext(`${HASH} ${KEY} ({ hash, key })`);
// h = x; do h = h * 31 + n | 0; while (--n); return h ^ 77
const PLAIN = [1, 9, 2, 31, 3, 2, 4, 77];
const script = ([seed, own]) => `const run = (function () {
  ${HASH} ${KEY}
  const P = [${PLAIN.map((v, i) => v ^ key(i, seed))}];
  ${own}
  const at = (i) => P[i] ^ key(i, SEED);
  return function (n, x) {
    let p = 0, h, r;
    const H = [, function () { h = x + at(p++) - 9; }, function () { h = Math.imul(h, at(p++)) + n | 0; },
      function () { const to = at(p++); if (--n) p = to; }, function () { r = h ^ at(p++); }];
    while (r === undefined) H[at(p++)]();
    return r;
  };
})();`;
const OWN = hash('some text') ^ 77;
const FORMS = {
  'a number': [4711, 'const SEED = 4711;'],
  'made of a text': [OWN, "const T = 'some text', SEED = hash(T) ^ 77;"],
  'made of two texts': [hash('some text') ^ hash('b'), "const SEED = hash('some text') ^ hash('b');"],
  'made of a text and of how long a list is': [
    hash('1,2,3') ^ 9,
    "const Q = [1, 2, 3], SEED = hash('1,2,3') ^ Math.imul(Q.length, 3);",
  ],
  'made of a text that a built-in function makes': [
    hash('SOME TEXTSOME TEXT'),
    "const SEED = hash('some text'.repeat(2).toUpperCase());",
  ],
  'made of a text that was packed': [hash('some text'), "const SEED = hash(decodeURIComponent('some%20text'));"],
  'made of a variable of the page that the script sets itself': [
    OWN,
    "globalThis.T = 'some text'; const SEED = hash(T) ^ 77;",
  ],
  'made of a branch in a call': [
    hash('ab'),
    "function pick(t) { if (t.length > 1) return hash(t); return 5; } const SEED = pick('ab');",
  ],
};
const INPUTS = [[1, 3], [2, 9], [9, 4], [14, 77]]; // prettier-ignore

const read = async (source, call) => {
  const [records] = await traceOf(`${source} ${call}`);
  const choice = await chooseVm(records, resultOf);
  assert.ok(choice.chosen, JSON.stringify(readingOf(choice)));
  return { reading: readingOf(choice), ...decompile(choice.chosen.lifted, choice.chosen.explained) };
};

for (const [name, form] of Object.entries(FORMS))
  test(`a key that is ${name}`, { skip }, async () => {
    const source = script(form);
    const { reading, code } = await read(source, 'run(6, 5)');
    assert.equal(reading.state, 'checked', `${reading.why}\n${code}`);
    assert.match(code, /31/);
    assert.match(code, /\^ 77/);
    assert.doesNotMatch(code, /45d9f3b/, 'an operand is a number and not how it is decoded');
    const [program, own] = [vm.runInNewContext(`(${code})`), vm.runInNewContext(`${source} run`)];
    // What the program takes stands in the order in which it is asked for.
    const isTurned = program(6, 5) !== own(6, 5);
    for (const input of INPUTS)
      assert.equal(program(...(isTurned ? input.toReversed() : input)), own(...input), `${input}\n${code}`);
  });

// Another text gives another program, so a code without the key would be right for this one text only.
const GIVEN = {
  'the caller gives': [
    script([OWN, 'let SEED; const init = (t) => { SEED = hash(t) ^ 77; };']).replace(
      'function (n, x) {',
      'function (t, n, x) { init(t);',
    ),
    "run('some text', 6, 5)",
  ],
  // One number after the other out of the last one, more of them than functions can call each other
  'the caller gives as a long text': [
    script([hash('some text'.repeat(2500)), 'let SEED; const init = (t) => { SEED = hash(t); };']).replace(
      'function (n, x) {',
      'function (t, n, x) { init(t);',
    ),
    "run('some text'.repeat(2500), 6, 5)",
  ],
  // Each has the same text in the recording, and could have another one on another day or in another browser.
  'the clock picks': [
    `globalThis.T = Date.now() > 1 ? 'some text' : 'other'; ${script([OWN, 'const SEED = hash(T) ^ 77;'])}`,
    'run(6, 5)',
  ],
  'the clock picks a part of': [
    `const T = 'some ' + (Date.now() > 1 ? 'text' : 'x'); ${script([OWN, 'const SEED = hash(T) ^ 77;'])}`,
    'run(6, 5)',
  ],
  'the clock picks and a built-in function changes': [
    `const T = Date.now() > 1 ? 'SOME TEXT' : 'x'; ${script([OWN, 'const SEED = hash(T.toLowerCase()) ^ 77;'])}`,
    'run(6, 5)',
  ],
  'hangs on what the page has': [
    script([OWN, "const SEED = hash('some text' + (typeof window === 'undefined' ? '' : 'w')) ^ 77;"]),
    'run(6, 5)',
  ],
  'a value of the page picks': [
    `globalThis.T = 1; ${script([OWN, "function pick() { if (T) return hash('some text') ^ 77; return 3; } const SEED = pick();"])}`,
    'run(6, 5)',
  ],
};
for (const [name, [source, call]] of Object.entries(GIVEN))
  test(`a key that ${name} is an input`, { skip }, async () => {
    const { reading, code } = await read(source, call);
    assert.doesNotMatch(reading.why.join(), /call stack/);
    assert.ok(reading.state !== 'checked' || /45d9f3b/.test(code), `${reading.state}\n${code}`);
  });
