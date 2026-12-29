// What Brave's shields make up is not in the answers of a recording, so no replay gives it back. The two recordings
// show what the page read, and a replay whose page read something else must not be called the same.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ANSWER, AnswerWriter } from '../src/answers.js';
import { judge, keepTape, leftNote, readRun, tapeOf, tell } from '../src/replay.js';
import { Store } from '../src/store.js';
import { soFar } from '../src/trace-run.js';
import { Recording } from './write-recording.js';

const FRAME = '1'.repeat(32);
const URL = 'https://a.example/';

/** A page that reads the names of its plugins. `isReplay`: the way a browser with a tape records it. */
function visit(names, { isReplay = false, url = URL } = {}) {
  const r = new Recording();
  r.add('PartBegin', { value: Date.UTC(2026, 0, 1) }, { process: 0, stream: 0, at: 0 });
  r.add('StreamBegin', { version: 1, type: 'page', result: 1, flags: 1 }, { at: 1, realm: 0 });
  r.add('RealmBegin', { url, frame: FRAME, top: FRAME, path: '0' }, { at: 1 });
  const answers = new AnswerWriter();
  answers.add({ api: 'PluginArray.get length', first: 0, count: 1, kind: ANSWER.number, number: names.length });
  r.add('Answers', { value: answers.bytes(), url, ...(isReplay && { task: 1 }) }, { at: 2 });
  for (const [n, value] of names.entries())
    r.add('ApiCall', { api: 'Plugin', name: 'get name', value, valueKind: 'string', total: n + 1 }, { at: 3 + n });
  r.add('RingEnd', { count: 0, result: 1, total: 0 }, { stream: 0, realm: 0, at: 50 });
  return r.bytes;
}
function session(t, names) {
  const store = Store.temporary();
  t.after(() => store.remove());
  const write = (bytes, name) => {
    const file = path.join(store.dir, name);
    fs.writeFileSync(file, bytes);
    return file;
  };
  const { realms, threads, places, scripts, unkept } = readRun(write(visit(names), 'visit'));
  const source = keepTape(store, realms, threads(), { places, scripts, unkept });
  const replay = (others, how, from = source) =>
    judge(store, from, write(visit(others, { isReplay: true, ...how }), 'replay'), { shields: true });
  return { store, source, replay };
}

test('other plugins than in the recording are named, and the replay is not the same', (t) => {
  const { replay } = session(t, ['PDF one', 'made up']);
  const same = replay(['PDF one', 'made up']);
  assert.equal(same.same, true, tell(same).join(' '));
  assert.equal(leftNote(same), null);
  for (const others of [
    ['PDF one', 'invented'],
    ['made up', 'PDF one'],
  ]) {
    const report = replay(others);
    assert.deepEqual([report.same, report.real, report.left], [false, 0, 0]);
    assert.deepEqual(report.others, [{ api: 'Plugin.get name', url: URL, worker: false, isCut: false }]);
    assert.match(leftNote(report), /other values of Plugin\.get name than then/);
    assert.match(tell(report).join(' '), /Not given back: the page read other values of Plugin\.get name than then\./);
    assert.doesNotMatch(tell(report).join(' '), /given again|invented|made up/, 'no value is told');
  }
});

// A replay for one request is ended soon after that was sent (371). `left`: what the tape still held then.
const cut = (replay, names, from) => soFar({ ...replay(names, {}, from), left: 5 });

test('a replay that was ended early and got other plugins is not the same', (t) => {
  const { replay } = session(t, ['PDF one', 'made up']);
  for (const names of [['PDF one', 'invented'], ['invented']]) {
    const report = cut(replay, names);
    assert.deepEqual([report.same, report.others.map((x) => x.api)], [false, ['Plugin.get name']]);
    assert.match(leftNote(report), /other values of Plugin\.get name than then/);
  }
});

test('a replay that was ended early is not the same when nobody knows what the plugins were', (t) => {
  const { replay, source } = session(t, ['PDF one', 'made up']);
  const { unkept, ...older } = source;
  assert.ok(unkept);
  const report = cut(replay, ['PDF one'], older);
  assert.deepEqual([report.same, report.unsure], [false, ['Plugin.get name']]);
});

test('a replay that was ended early is the same as far as it came', (t) => {
  const { replay } = session(t, ['PDF one', 'made up']);
  for (const names of [[], ['PDF one'], ['PDF one', 'made up']]) assert.equal(cut(replay, names).same, true);
  assert.equal(soFar(replay(['PDF one'])).same, true, 'also when nothing else was left');
});

test('a session saved without them says that nobody knows', (t) => {
  const { replay, source } = session(t, ['PDF one']);
  const { unkept, ...older } = source;
  assert.ok(unkept);
  const report = replay(['PDF one'], {}, older);
  assert.deepEqual([report.same, report.unsure], [false, ['Plugin.get name']]);
  assert.match(leftNote(report), /nobody knows whether the page read the recorded values of Plugin\.get name/);
});

test('an older session with its recording gets them when it is replayed', (t) => {
  const { store, source } = session(t, ['PDF one']);
  const { unkept, ...older } = source;
  const started = '2026-01-01';
  const id = store.insert('instances', { label: 'a', url: URL, started, config: JSON.stringify(older) });
  fs.mkdirSync(path.join(store.dir, 'recordings'), { recursive: true });
  fs.writeFileSync(path.join(store.dir, 'recordings', `${id}.c1rec`), visit(['PDF one']));
  assert.equal(tapeOf(store, store.instance(id)).unkept, unkept);
});
