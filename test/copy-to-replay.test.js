// A watched session keeps only its recording, and the tape of a replay is made from it when it is first needed. Whoever
// replays a copy needs the tape before the copy is made.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ANSWER, AnswerWriter } from '../src/answers.js';
import { copyToReplay, hadShields, judge, leftNote } from '../src/replay.js';
import { Store } from '../src/store.js';
import { readTapes } from '../src/tape.js';
import { harness } from '../src/verbs.js';
import { serve, skip } from './c1-page.js';
import { clear } from './clear.js';
import { Recording } from './write-recording.js';

const FRAME = '1'.repeat(32);

function visit() {
  const r = new Recording();
  r.add('PartBegin', { value: Date.UTC(2026, 0, 1) }, { process: 0, stream: 0, at: 0 });
  r.add('StreamBegin', { version: 1, type: 'page', result: 1, flags: 1 }, { at: 1, realm: 0 });
  r.add('RealmBegin', { url: 'https://a.example/', frame: FRAME, top: FRAME, path: '0' }, { at: 1 });
  const tape = new AnswerWriter();
  tape.add({ api: 'Storage.getItem', first: 0, count: 1, kind: ANSWER.latin1, text: Buffer.from('kept') });
  r.add('Answers', { value: tape.bytes() }, { at: 3 });
  r.add('RingEnd', { count: 0, result: 1, total: 0 }, { stream: 0, realm: 0, at: 5 });
  return r;
}
function stores(t) {
  const both = [Store.temporary(), Store.temporary()];
  t.after(() => both.forEach((s) => s.remove()));
  return both;
}
const watched = (store) =>
  store.insert('instances', { label: 'a', url: 'https://a.example/', started: '2026-01-01', config: '{}' });

test('the copy of a watched session has its recorded answers', (t) => {
  const [store, room] = stores(t);
  const id = watched(store);
  const folder = path.join(store.dir, 'recordings');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, `${id}.c1rec`), visit().bytes);
  const { tape } = JSON.parse(copyToReplay(store, id, room).config);
  assert.ok(tape);
  assert.equal(readTapes(room.get(tape)).length, 1);
});

test('without recorded answers the reason is told', (t) => {
  const [store, room] = stores(t);
  const copy = copyToReplay(store, watched(store), room);
  const report = judge(room, JSON.parse(copy.config));
  assert.match(leftNote(report), /recorded answers \(the session was saved without the answers its pages were given\)/);
});

const PAGE = '<!doctype html><title>watched</title><link rel="icon" href="data:,"><script src="/s.js"></script>';
const SENDS = "fetch('/in', { method: 'POST', body: JSON.stringify({ wide: screen.width }) });";
test('payload explains a request of a watched session', { skip, timeout: 120000 }, async (t) => {
  const home = await serve(t, { '/': ['text/html', PAGE], '/s.js': ['text/javascript', SENDS] });
  const store = Store.temporary();
  t.after(() => store.close?.());
  t.after(() => clear(t, store.dir));
  const { call } = harness(store, { typed: false });
  await call('watch', { url: `${home}/`, seconds: 3, headless: true });
  const id = store.all('SELECT id FROM instances')[0].id;
  const { events } = await call('events', { id, kind: 'send', limit: 100 });
  const { event } = events.find((e) => JSON.stringify(e).includes('/in'));
  const answer = await call('payload', { id, event });
  const field = answer.fields?.find((f) => f.data.field === 'wide');
  assert.deepEqual(
    field?.made_of.map((m) => m.api),
    ['Screen.width'],
    JSON.stringify(answer).slice(0, 600),
  );
});

test('a replay has the shields of its recording, and those of a person show by the code they ran', (t) => {
  const [store] = stores(t);
  const session = (config, world) => {
    const id = store.insert('instances', { label: 'a', url: 'https://a.example/', started: '', config });
    if (world)
      store.insert('scripts', { instance: id, url: '', kind: 'url', hash: store.put(Buffer.from('1')), world });
    return hadShields(store, store.instance(id));
  };
  assert.equal(session('{"shields":true}'), true);
  assert.equal(session('{"shields":false}', 'Brave itself (world 7)'), false, 'what is written down counts first');
  assert.equal(session('{}', 'Brave itself (world 7)'), true);
  assert.equal(session('{}', 'an extension'), false);
  assert.equal(session('{}'), false);
});
