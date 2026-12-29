// localStorage.name is read without a call. The recording has the answer for a replay, and from that the reading views
// say who read it, how often and what came back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ANSWER, AnswerWriter } from '../src/answers.js';
import { importRecording } from '../src/import.js';
import { value } from '../src/overview.js';
import { unsearched } from '../src/find.js';
import { gapsOf } from '../src/follow.js';
import { MOST_VALUES, nameAt } from '../src/property-reads.js';
import { Session } from '../src/session.js';
import { placeOfMark } from '../src/stepper.js';
import { Store } from '../src/store.js';
import { tapeOf } from '../src/replay.js';
import { readTapes } from '../src/tape.js';
import { Recording } from './write-recording.js';

const FRAME = '1'.repeat(32);
const SOURCE = "localStorage.getItem('id');\nlocalStorage.id;\nsessionStorage['a b'];\nlocalStorage[key];";
const CALL = { script: 1, line: 1, column: 14 };
const BY_NAME = { script: 1, line: 2, column: 14 };
const QUOTED = { script: 1, line: 3, column: 16 };
const BY_KEY = { script: 1, line: 4, column: 14 };
const varint = (n) => (n < 128 ? [n] : [(n & 127) | 128, ...varint(Math.floor(n / 128))]);
const packed = (...numbers) => Buffer.from(numbers.flatMap(varint));

// `calls` of getItem(), and `runs` of answers: [place, value, how often].
function recording(calls, runs, { flags = 1, isCounted = true, named } = {}) {
  const r = new Recording();
  let sequence = 0;
  const add = (kind, fields, more) => {
    r.add(kind, fields, more);
    return sequence++;
  };
  r.add('PartBegin', { value: Date.UTC(2026, 0, 1) }, { process: 0, stream: 0, at: 0 });
  add('StreamBegin', { version: 1, type: 'page', result: 1, flags }, { at: 1, realm: 0 });
  add('RealmBegin', { url: 'https://a.example/', frame: FRAME, top: FRAME, path: '0' }, { at: 1 });
  add('ScriptCompiled', { script: 1, url: 'https://a.example/a.js', source: SOURCE, stack: [] }, { at: 1 });
  const call = { api: 'Storage', name: 'getItem', value: 'x', valueKind: 'string', stack: [CALL] };
  let last;
  for (let n = 1; n <= calls; n *= 2) last = add('ApiCall', { ...call, total: n, count: n, call: n - 1 }, { at: 2 });
  if (named) add('ApiCall', { ...call, ...named, flags: 1, total: 1, count: 1 }, { at: 2 });
  const tape = new AnswerWriter();
  let first = 0;
  for (const [place, text, count] of runs) {
    tape.add({ api: 'Storage.getItem', first, count, place, kind: ANSWER.latin1, text: Buffer.from(text) });
    first += count;
  }
  add('Answers', { value: tape.bytes() }, { at: 3 });
  if (flags && calls && isCounted)
    add('Counts', { offset: 1e9, total: packed(last, calls), count: packed(last, calls) }, { at: 4 });
  r.add('RingEnd', { count: 0, result: 1, total: isCounted ? 0 : 1 }, { stream: 0, realm: 0, at: 5 });
  return r;
}
function read(...from) {
  const session = new Session();
  session.feed(recording(...from).bytes);
  session.end();
  const reads = session.items.filter((i) => i.how === 'read by name');
  const total = session.totals.reduce((n, t) => n + t.n, 0);
  const names = reads.map((i) => session.raws.get(i.id)?.args[0]);
  return { session, reads, total, names, values: reads.map((i) => session.raws.get(i.id)?.value) };
}

test('reads by name have their line, name and value, and the total is exact', () => {
  const { session, reads, total, names, values } = read(4, [
    [CALL, 'x', 4],
    [BY_NAME, 'y', 5],
    [QUOTED, 'z', 1],
    [BY_KEY, 'w', 1],
  ]);
  assert.deepEqual(names, ['id', 'a b', undefined]);
  assert.deepEqual(values, ['y', 'z', 'w']);
  assert.deepEqual(reads.map((i) => [i.name, i.group, i.who.line]), [2, 3, 4].map((line) => ['Storage.getItem', 'Storage', line])); // prettier-ignore
  assert.equal(total, 11);
  assert.equal(new Set(session.items.map((i) => `${i.mark}`)).size, session.items.length);
});

test('equal answers in a row can hold calls, so the line gets what is sure and the total what is true', () => {
  const { reads, total } = read(2, [[BY_NAME, 'x', 6]]);
  assert.deepEqual([reads[0].count, total], [1, 6]);
});

test('without any call every answer was a read by name, though not always of this line', () => {
  const { reads, total } = read(0, [[BY_NAME, 'x', 3], [BY_NAME, 'y', 1], [BY_NAME, 'x', 2]]); // prettier-ignore
  assert.deepEqual([reads.map((i) => [i.count, i.again?.n]), total], [[[1, 1], [1, undefined]], 6]); // prettier-ignore
});

test('of one line that reads ever new values those after a limit are one event, which says so', () => {
  const runs = Array.from({ length: MOST_VALUES + 200 }, (_, n) => [BY_KEY, `value ${n}`, 1]);
  const { reads, session, total } = read(0, [...runs, [BY_KEY, 'value 7', 1]]);
  assert.deepEqual([reads.length, total], [MOST_VALUES + 1, MOST_VALUES + 201]);
  const [last, first] = [reads.at(-1), reads[7]];
  assert.deepEqual([last.isRest, last.again.n, session.raws.has(last.id)], [true, 199, false]);
  assert.equal(first.again.n, 1, 'a value that was told before still counts there');
  assert.match(last.value, /only counted/);
  assert.match(gapsOf({ session })[0].detail, /^200 reads by name .* 5000 different/);
  assert.match(unsearched({ session })[0], /^200 reads of a storage by name/);
  assert.deepEqual(gapsOf({ session: read(0, runs.slice(0, 200)).session }), []);
});

test('a newer browser writes them down itself, and nothing is counted twice', () => {
  const named = { value: 'y', stack: [BY_NAME], arguments: [{ value: 'id', kind: 'string' }] };
  const { reads, total, names } = read(2, [[CALL, 'x', 2], [BY_NAME, 'y', 1]], { named }); // prettier-ignore
  assert.deepEqual([reads.map((i) => i.count), names, total], [[1], ['id'], 3]);
  const written = { ...named, name: 'setItem' };
  const { session } = read(0, [], { named: written });
  assert.deepEqual(session.items.map((i) => [i.name, i.how, i.count]), [['Storage.setItem', 'set by name', 1]]); // prettier-ignore
});

test('numbers that were not written, and older browsers, never make too many', () => {
  const runs = [[CALL, 'x', 4], [BY_NAME, 'y', 2]]; // prettier-ignore
  assert.equal(read(4, runs, { isCounted: false }).total, 6);
  assert.equal(read(4, runs, { flags: 0 }).total, 4 + 1);
});

test('a saved session gives the value again, and a replay can be stopped there', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-by-name-'));
  const store = new Store(dir);
  t.after(() => {
    store.close?.();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const file = path.join(dir, 'a.c1rec');
  fs.writeFileSync(file, recording(2, [[CALL, 'x', 2], [BY_NAME, 'y', 5]]).bytes); // prettier-ignore
  const id = importRecording(store, file);
  const rows = store.all('SELECT id, data FROM events WHERE instance=?', id);
  const { id: event, data } = rows.find((row) => JSON.parse(row.data).how === 'read by name');
  assert.equal(value(store, { event }, (v) => v).value, 'y');
  const tapes = readTapes(store.get(tapeOf(store, store.instance(id)).tape));
  const { call } = placeOfMark(store, id, tapes, JSON.parse(data).mark);
  assert.equal(call, 2);
});

test('the name is taken from the code only when it is written there', () => {
  const at = (code, name) => nameAt(code, code.indexOf(name));
  assert.equal(at('localStorage.token;', 'token'), 'token');
  assert.equal(at('localStorage?.token;', 'token'), 'token');
  assert.equal(at('const { token } = localStorage;', 'token'), 'token');
  assert.equal(at("s['a b']", "'"), 'a b');
  assert.equal(at('s[token]', 'token'), undefined);
  assert.equal(at("s['a' + b]", "'"), undefined);
  assert.equal(nameAt('x', undefined), undefined);
});

test('every value that one line read by name is there, however many', () => {
  const texts = Array.from({ length: 150 }, (_, i) => `value-number-${i}`);
  const session = new Session();
  session.feed(recording(0, texts.map((text) => [BY_KEY, text, 1])).bytes); // prettier-ignore
  session.end();
  const known = JSON.stringify([...session.raws.values()]);
  assert.deepEqual(
    texts.filter((text) => !known.includes(`"${text}"`)),
    [],
  );
});
