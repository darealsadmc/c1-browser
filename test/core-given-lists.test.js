// A function of the script that makes a list out of what it is given, called by several instructions: the bytes of a
// text in base64 or a table for a number. The code has to say what it gives: with its text where that says everything,
// and otherwise with what it gave in the recording.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const skip = noHook || noCore;
const KEY = 77;
const TEXTS = ['sum: ', ' and ', '!'];
const bytesOf = (text) => [...text].map((letter, i) => letter.charCodeAt(0) ^ (KEY + i));
const hidden = (text) => Buffer.from(bytesOf(text)).toString('base64');
const CODE = [
  1, 0, 0, 5, 2, 0, 1, 1, 3, 0, 8, 2, 0, 1, 2, 0, 9, 2, 0, 3, 1, 1, 1, 0, 1, 2, 1, 1, 0, 4, 2, 0, 1, 0, 1, 2, 1, 1, 0,
  7, 2, 0, 4,
];
const KNOWN = JSON.stringify(Object.fromEntries(TEXTS.map((text) => [hidden(text), bytesOf(text)])));
// The program of test/hook.js has no browser and no Node, so the script brings its own decoder.
const scriptOf = (bytes) => `globalThis.INPUT = [7, 'x'];
const K = ${JSON.stringify(TEXTS.map(hidden))}, known = ${KNOWN}; let calls = 0;
${bytes}
function textOf(s, k) { const b = bytesOf(s); let out = '';
  for (let i = 0; i < b.length; i++) out += String.fromCharCode(b[i] ^ k + i); return out; }
(function (x, y) { let p = 0, a = ''; const c = ${JSON.stringify(CODE)};
  const H = [() => { x = x * 3 + c[p++] | 0; }, () => { a = a + textOf(K[c[p++]], ${KEY}); },
    () => { a = a + x; p++; }, () => { a = a + y; }, () => { const r = a; a = null; return r; }];
  while (true) { const r = H[c[p++]](); if (a === null) return r; } })(INPUT[0], INPUT[1]);`;
const ofScript = async (script) => {
  const [records] = await traceOf(script);
  const vm = await vmOf(records);
  return { ...vm.reading, code: programOf(vm).code };
};
const isChecked = ({ state, why, trial }) => {
  assert.equal(state, 'checked', why.join('; '));
  assert.equal(trial.same, trial.tried);
  assert.ok(trial.answers > 10, `${trial.answers} answers`);
};

test('a function that uses nothing else stands in the code', { skip, timeout: 120_000 }, async () => {
  const one = await ofScript(
    scriptOf(`function bytesOf(s) {
      const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', out = []; let b = 0, n = 0;
      for (const c of s) { if (c === '=') break; b = b << 6 | A.indexOf(c); n += 6;
        if (n >= 8) { n -= 8; out.push(b >> n & 255); } } return out; }`),
  );
  isChecked(one);
  assert.match(one.code, /const (\w+) = function \(s\)[^]*\b\1\.call\(undefined, "/);
});

const LISTS = {
  'a list': ['known[s].slice()', /return \[62, 59, 34, 106, 113\];/],
  'typed bytes': ['Uint8Array.from(known[s])', /return Uint8Array\.of\(62, 59, 34, 106, 113\);/],
};
for (const [name, [gives, line]] of Object.entries(LISTS))
  test(`what one gave that uses more stands there as ${name}`, { skip, timeout: 120_000 }, async () => {
    const one = await ofScript(scriptOf(`function bytesOf(s) { return ${gives}; }`));
    isChecked(one);
    assert.match(one.code, line);
    // For anything else nobody knows it.
    assert.match(one.code, /return stopped\("nobody recorded what it gives for this"\);/);
  });

// Nothing that it is given says which list comes.
test('a function that gives another list each time has no answers', { skip, timeout: 120_000 }, async () => {
  const one = await ofScript(scriptOf('function bytesOf(s) { calls++; return known[s].map((b) => b ^ (calls & 1)); }'));
  assert.notEqual(one.state, 'checked');
  assert.doesNotMatch(one.code, /return \[\d/);
});
