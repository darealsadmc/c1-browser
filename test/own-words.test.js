// What C1 says itself is never hidden, and a short value of one recording does not disturb answers about another.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { isOwnAt } from '../src/own-words.js';
import { Secrets } from '../src/secrets.js';
import { desk } from './desk.js';
import { shop } from './shop.js';

// Found in an answer: this value holds "function", eight letters of it in a row are enough to be hidden.
const KIND = 'a1function9x-22';
const SHORT = 'q8Zr2LmX9p';
const LONG = 'w7Tr4Kd9Xc2Vb6Nm1Qz8';
const keeps = (value) => (site, at) =>
  site.read(at(1), 'Storage', 'getItem', value, { args: [{ value: 'k', kind: 'string' }] });
const says = (value) => (site, at) => site.message(at(1), `it is ${value}, a function`);
const visit = (...parts) => shop({ extra: (site, at) => parts.forEach((part) => part(site, at)) });

test('a stored value that holds an ordinary word changes no sentence and no field name', async (t) => {
  const { call, file, save } = desk(t, { typed: true, mask: true });
  save([file('visit.c1rec', visit(keeps(KIND), says(KIND)))]);
  const module = path.join(import.meta.dirname, 'data', 'hashes-Os.wasm');
  const plain = desk(t, { typed: true, mask: false });
  for (const show of [undefined, 'check']) {
    const input = { module, ...(show && { show }) };
    assert.deepEqual(await call('wasm', input), await plain.call('wasm', input));
  }
  const events = JSON.stringify(await call('events', { recording: '1', limit: 100 }));
  assert.ok(!events.includes(KIND));
  assert.match(events, /, a function/, 'the word itself is no secret');
});

test('only whole words and sentences of C1 count as its own', () => {
  const at = (text, part) => [text, text.indexOf(part), text.indexOf(part) + part.length];
  assert.ok(isOwnAt(...at('a function here', 'function')));
  assert.ok(isOwnAt(...at('window.document', 'window.document')));
  for (const [text, part] of [
    ['myfunctionX', 'function'],
    ['hunterblue', 'hunterblue'],
    ['function 7Kd2', 'function 7Kd2'],
    ['function return window document name', 'function return window document name'],
  ]) {
    assert.ok(!isOwnAt(...at(text, part)), text);
  }
});

test('a short value counts in answers about its own recording, a long one and a password everywhere', async (t) => {
  const { call, file, store, save } = desk(t, { typed: true, mask: true });
  const login = (site, at) =>
    site.request(at(1), 'https://shop.example/in', { method: 'POST', body: '{"password":"Kx3~late9"}' });
  const own = file('own.c1rec', visit(keeps(SHORT), keeps(LONG), says(SHORT), login));
  const other = file('other.c1rec', visit(says(SHORT), says(LONG), says('Kx3~late9')));
  save([own]);
  const told = async (input) => JSON.stringify(await call('events', { limit: 100, ...input }));
  for (const recording of ['1', own]) assert.ok(!(await told({ recording })).includes(SHORT), recording);
  const there = await told({ recording: other });
  assert.ok(there.includes(SHORT));
  assert.ok(!there.includes(LONG));
  assert.ok(!there.includes('Kx3~late9'));
  // Saved, it can also be asked for without its name. Then nobody knows which recording an answer is about.
  save([other]);
  const [{ id }] = store.all("SELECT id FROM events WHERE instance=2 AND instr(data, 'it is q8') LIMIT 1");
  assert.ok(!JSON.stringify(await call('value', { event: id })).includes(SHORT));
  assert.ok(!JSON.stringify(await call('search', { text: 'it is ' })).includes(SHORT));
});

test('names of fields stay, and a name that a page chose does not', () => {
  const secrets = new Secrets();
  secrets.hide({ body: JSON.stringify({ password: 'functions' }) });
  secrets.hide({ body: JSON.stringify({ password: 'made-up-7' }) });
  const { result } = secrets.hide({ functions: 9, 'made-up-7': 1 });
  assert.deepEqual(Object.keys(result), ['functions', '<hidden: 9 characters>']);
});
