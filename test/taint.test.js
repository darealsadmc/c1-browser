// Where values come from, with answers known in advance: small scripts in the real V8 with the hook.
import assert from 'node:assert/strict';
import test from 'node:test';
import { follow } from '../src/taint.js';
import { run, skip } from './hook.js';

const handedBy = async (source) => {
  const { recording } = await run(source, true, undefined, ['--steps']);
  assert.deepEqual(recording.problems, []);
  const { handed, odd } = follow(recording.records);
  assert.equal(odd, 0, 'every value was understood');
  return handed;
};
// The test program has no browser. Symbol.for() stands for a way out: it is a built-in this tool has no rule for.
const pieces = async (source) => {
  const [last] = (await handedBy(source)).slice(-1);
  return last?.pieces.map(({ text, from }) => [text, Object.fromEntries(from)]) ?? [];
};
const names = (list) => list.map(([, from]) => Object.keys(from).sort().join('+'));

test('each part of a text put together keeps its own source', { skip }, async () => {
  const list = await pieces(`const t = Date.now(), r = Math.random(); Symbol.for('t=' + t + '&r=' + r + '&end');`);
  assert.deepEqual(names(list), ['', 'Date.now', '', 'Math.random', '']);
  assert.deepEqual([list[0][0], list[2][0], list[4][0]], ['t=', '&r=', '&end']);
});

test('through XOR, a table, fromCharCode, join and btoa', { skip }, async () => {
  const list = await pieces(`
    const plain = 'ab' + (Date.now() % 10) + 'cd';
    const key = [7, 11, 13];
    const out = [];
    for (let i = 0; i < plain.length; i++) out.push(String.fromCharCode(plain.charCodeAt(i) ^ key[i % 3]));
    Symbol.for(out.join(''));`);
  assert.deepEqual(names(list), ['', 'Date.now', '']);
  assert.deepEqual(
    list.map(([text]) => text.length),
    [2, 1, 2],
  );
});

test('a hash is made of everything that went in', { skip }, async () => {
  const list = await pieces(`
    const text = 'x' + Date.now() + Math.random();
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    Symbol.for((h >>> 0).toString(16));`);
  assert.deepEqual(names(list), ['Date.now+Math.random']);
});

test('objects written as JSON are split by field, and what only picks something says so', { skip }, async () => {
  const list = await pieces(`
    const data = {}; data.t = Date.now(); data.fixed = 'same'; data.list = [1, Math.random()];
    Symbol.for(JSON.stringify(data));`);
  assert.deepEqual(names(list), ['', 'Date.now', '', 'Math.random', '']);
  const picked = await pieces(`const table = ['no', 'yes']; Symbol.for(table[Date.now() % 2]);`);
  assert.deepEqual(
    picked.map(([, from]) => from),
    [{ 'Date.now': 'choice' }],
  );
});

test('nothing is lost in nested objects, whatever they become', { skip }, async () => {
  const list = await pieces(`
    const deep = { a: { b: [0, { c: 1 }] } }; deep.a.b[1].c = Date.now();
    let h = 0; for (const ch of JSON.stringify(deep)) h = (h * 31 + ch.charCodeAt(0)) | 0;
    Symbol.for('' + h);`);
  assert.deepEqual(names(list), ['Date.now']);
});

test('templates, copies of objects and callbacks', { skip }, async () => {
  const list = await pieces('const o = { a: 0 }; o.a = Date.now(); const c = { ...o }; Symbol.for(`a${c.a}b`);');
  assert.deepEqual(names(list), ['', 'Date.now', '']);
  // Who calls the function is a built-in, so where its parameter came from is not known, and that is said.
  const mapped = await pieces(`Symbol.for([Date.now()].map((x) => x + 1).join())`);
  assert.ok(names(mapped).join().includes('unknown: parameter') || names(mapped).join().includes('Date.now'));
});

test('what `new` makes is only a source where it reads something', { skip }, async () => {
  const from = async (code) => [...new Set(names(await pieces(code)).filter(Boolean))].join();
  assert.equal(await from('const b = new Uint8Array(2); Symbol.for(String.fromCharCode(b[0], 65));'), '');
  assert.equal(
    await from('const b = new Uint8Array(2); b[1] = Math.random() * 9; Symbol.for(b.join());'),
    'Math.random',
  );
  assert.equal(await from('Symbol.for(new Uint8Array([Date.now() & 255]).join());'), 'Date.now');
  assert.equal(await from('Symbol.for(JSON.stringify({ a: [1, 2], m: new Map() }));'), '');
  assert.equal(await from('Symbol.for(JSON.stringify([new Date()]));'), 'new Date');
  assert.equal(await from('Symbol.for(JSON.stringify([new Date(5)]));'), '');
});

test('Map and Set keep what they are given and are no way out', { skip }, async () => {
  const list = await pieces(`const m = new Map(); m.set('t', Date.now()); const s = new Set(); s.add(Math.random());
    if (s.has(3) || m.has('q')) h = 1; Symbol.for('' + m.get('t'));`);
  assert.equal(list.length, 1);
  assert.ok(names(list)[0].split('+').includes('Date.now'));
});

test('an object counts as it was when it was used', { skip }, async () => {
  const list = await pieces(`
    const data = { t: 1 }; data.t = Date.now(); const text = JSON.stringify(data);
    data.t = Math.random(); Symbol.for(text);`);
  assert.deepEqual(names(list), ['', 'Date.now', '']);
});

test('a cipher where every character depends on the one before', { skip }, async () => {
  const list = await pieces(`
    const plain = 'abc' + (Date.now() % 10) + 'def';
    let out = 'k';
    for (let i = 0; i < plain.length; i++) out += String.fromCharCode(plain.charCodeAt(i) ^ (out.charCodeAt(i) & 15));
    Symbol.for(out);`);
  assert.deepEqual(
    list.map(([text, from]) => [text.length, Object.keys(from)]),
    [
      [4, []],
      [4, ['Date.now']],
    ],
  );
});

test('constants alone are not reported', { skip }, async () => {
  assert.deepEqual(await handedBy(`Symbol.for('a' + 'b'.toUpperCase() + 3)`), []);
});
