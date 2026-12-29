// The record of a page can stand behind those of a frame in it. What is told of a frame waits until its page is known.
import assert from 'node:assert/strict';
import test from 'node:test';
import { gapsOf } from '../src/follow.js';
import { readRecording } from '../src/recording.js';
import { Session } from '../src/session.js';
import { Threads } from '../src/step-threads.js';
import { Recording } from './write-recording.js';

const HIDDEN = ['vault.example'];
const page = (site, frame = 'F1') => ({
  url: `https://${site}/`,
  origin: `https://${site}`,
  frame,
  top: 'F1',
  path: '0',
});
const read = {
  api: 'Navigator',
  name: 'get language',
  value: 'de',
  valueKind: 'string',
  count: 1,
  total: 1,
  stack: [],
};
const script = { script: 1, type: 0, url: 'https://ads.example/w.js', source: 'widget()', line: 0, column: 0 };

// A shop, a frame of ads.example at 1020 ms, and the page around it, which began at 1000 ms and is written last.
function visit(around = 'vault.example') {
  const recording = new Recording();
  const add = (kind, fields, process, at) => recording.add(kind, fields, { process, at });
  for (const process of [7, 8, 9]) add('StreamBegin', { type: 'page' }, process, 1);
  add('RealmBegin', page('shop.example'), 7, 2);
  add('RealmBegin', { ...page('ads.example', 'F2'), path: '0/1' }, 9, 1020);
  add('ScriptCompiled', script, 9, 1021);
  add('ApiCall', read, 9, 1022);
  const early = recording.bytes;
  add('RealmBegin', page(around), 8, 1000);
  const late = recording.bytes.subarray(early.length);
  add('ApiCall', read, 8, 1600);
  return { early, late, rest: recording.bytes.subarray(early.length + late.length), whole: recording.bytes };
}
const codeIn = (session) => session.scripts.filter((s) => s.source).length;

test('what a frame did waits for the page around it while the recording grows', () => {
  for (const [around, told] of [
    ['vault.example', 0],
    ['news.example', 1],
  ]) {
    const { early, late, rest } = visit(around);
    const session = new Session({ hidden: HIDDEN, places: true });
    session.feed(early);
    assert.deepEqual([session.scripts.length, session.items.length], [0, 0], 'nothing is decided yet');
    session.feed(late);
    session.feed(rest);
    assert.deepEqual([session.scripts.length, codeIn(session)], [1, told], around);
    session.end();
    assert.equal(session.items.filter((i) => i.url === 'https://ads.example/').length, told, around);
  }
});

test('somebody who hides nothing and asks for no places is told at once', () => {
  const session = new Session();
  session.feed(visit().early);
  assert.equal(codeIn(session), 1);
});

test('the places that are saved with a script name the page that came later', () => {
  const session = new Session({ places: true });
  session.feed(visit().whole);
  session.end();
  assert.ok(session.placeOf(session.scripts[0]).includes('vault.example'), session.placeOf(session.scripts[0]).join());
});

test('a trace is refused by all its pages, and not because one came late', () => {
  const of = (around) => {
    const threads = new Threads(HIDDEN);
    const { records } = readRecording(visit(around).whole);
    records.forEach((r) => threads.take(r));
    return () => threads.sorted();
  };
  assert.throws(of('vault.example'), /hidden from agents/);
  assert.throws(of('news.example'), /has no steps of V8/);
});

test('what is left out just before a tab goes to a hidden site is counted', () => {
  const recording = new Recording();
  const add = (kind, fields, process, at) => recording.add(kind, fields, { process, at });
  for (const process of [7, 8]) add('StreamBegin', { type: 'page' }, process, 1);
  add('RealmBegin', page('shop.example'), 7, 2);
  add('ApiCall', read, 7, 800);
  add('RealmBegin', page('vault.example'), 8, 1000);
  const session = new Session({ hidden: HIDDEN, places: true });
  session.feed(recording.bytes);
  session.end();
  assert.ok(session.items.every((i) => i.veiled));
  assert.deepEqual(session.justBefore, { events: 1, scripts: 0 });
  const { detail } = gapsOf({ session }).find((g) => g.what === 'hidden');
  assert.equal(detail, '1 event of shown pages left out, just before their tab went to a hidden site');
});

test('so is a request whose asker is read only after that', () => {
  const recording = new Recording();
  const NETWORK = 4294967295;
  const [url, id] = ['https://cdn.example/a', 'R1'];
  const add = (kind, fields, process, at) => recording.add(kind, fields, { process, at });
  for (const process of [7, 8]) add('StreamBegin', { type: 'page' }, process, 1);
  add('RealmBegin', page('shop.example'), 7, 2);
  add('NetworkRequest', { task: 1, request: id, process: 7, url, method: 'GET' }, NETWORK, 900);
  add('RealmBegin', page('vault.example'), 8, 1000);
  add('NetworkResponse', { task: 1, url, result: 200, headers: '' }, NETWORK, 1010);
  const early = recording.bytes;
  add('RequestStart', { name: id, url, frame: 'F1', stack: [] }, 7, 899);
  const late = recording.bytes.subarray(early.length);
  const session = new Session({ hidden: HIDDEN, places: true });
  session.feed(early);
  session.feed(late);
  session.end();
  assert.ok(session.items.every((i) => i.veiled));
  assert.deepEqual([session.justBefore.events, session.unasked.requests], [1, 0]);
});
