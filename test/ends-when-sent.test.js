// A replay for one request need not wait until the page rests: many a page has a timer and never does (197).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { skip } from './c1-page.js';
import { desk } from './desk.js';
import { capture } from '../src/capture.js';
import { importRecording } from '../src/import.js';
import { Store } from '../src/store.js';
import { lateNote, sentAgain, soFar, traceRun } from '../src/trace-run.js';

const url = 'https://shop.example/in';
function room(t) {
  const store = Store.temporary();
  t.after(() => store.remove());
  const instance = store.insert('instances', { label: '', url, started: '' });
  const add = (body, more = {}) =>
    store.insert('requests', {
      instance,
      url,
      method: 'POST',
      initiator: '{"type":"script"}',
      ...(body && { req_body: store.put(Buffer.from(body)) }),
      ...more,
    });
  return { store, instance, add };
}

test('only the same bytes to the same address count as sent again', (t) => {
  const { store, instance, add } = room(t);
  const again = sentAgain(store, { url: `${url}#x`, method: 'POST', body: Buffer.from('one') }, 0);
  add('two');
  add(null); // Its body can come a moment later
  add('one', { url: `${url}/more` });
  add('one', { method: 'PUT' });
  assert.equal(again.enough(instance), false);
  assert.equal(again.isMet, false);
  add('one');
  assert.equal(again.enough(instance), true);
  assert.equal(again.isMet, true);
});

test('without a body it is the request of a script, not the picture with the same address', (t) => {
  const { store, instance, add } = room(t);
  const again = sentAgain(store, { url, method: 'GET' }, 0);
  add(null, { method: 'GET', initiator: '{"type":"parser"}' });
  assert.equal(again.enough(instance), false);
  add(null, { method: 'GET' });
  assert.equal(again.enough(instance), true);
});

test('the replay goes on for a moment after it', (t) => {
  const { store, instance, add } = room(t);
  const again = sentAgain(store, { url, method: 'POST', body: Buffer.from('one') }, 60_000);
  add('one');
  assert.equal(again.enough(instance), false);
  assert.equal(again.isMet, true);
});

test('what such a replay did not come to is no difference, but another answer is', () => {
  const report = { able: true, same: false, real: 0, left: 5, first: undefined, problems: [], order: [] };
  assert.equal(soFar(report).same, true);
  assert.equal(soFar({ ...report, real: 1 }).same, false);
  assert.equal(soFar({ ...report, first: { why: 'x' } }).same, false);
  assert.equal(soFar({ able: false }).able, false);
  assert.equal(soFar(undefined), undefined);
});

test('a replay that its limit ended says so', () => {
  assert.match(lateNote(120), /ended after 120 seconds, while the page was still at work/);
  assert.equal(lateNote(undefined), undefined);
});

const PAGE = `<!doctype html><title>t</title><link rel=icon href="data:,"><script>
setInterval(() => { globalThis.x = 1 }, 300);
setTimeout(() => fetch('/in', { method: 'POST', body: JSON.stringify({ cores: navigator.hardwareConcurrency }) }), 200);
</script>`;
test('payload does not wait for a timer that never ends', { skip, timeout: 200_000 }, async (t) => {
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/plain');
    r.end(q.url === '/' ? PAGE : 'ok');
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { call, store, dir } = desk(t);
  const file = path.join(dir, 'visit.c1rec');
  const address = `http://127.0.0.1:${server.address().port}/`;
  await capture(store, address, { headless: true, timeout: 5000, recorded: (made) => fs.copyFileSync(made, file) });
  const session = importRecording(store, file);
  const recording = String(session);
  const { events } = await call('events', { recording, kind: 'send' });
  const { event } = events.find((e) => JSON.stringify(e).includes('/in'));
  const began = Date.now();
  const answer = await call('payload', { recording, event });
  assert.ok(Date.now() - began < 60_000, `it took ${Date.now() - began} ms`);
  assert.deepEqual(
    answer.fields.flatMap((f) => f.made_of.map((m) => m.api)),
    ['Navigator.hardwareConcurrency'],
  );
  assert.equal(answer.notes, undefined, JSON.stringify(answer.notes));

  // One that never comes again: the limit ends it, and it says so.
  const until = { url: `${address}other`, method: 'POST', body: Buffer.from('{}') };
  const run = await traceRun(store, session, { level: 'steps', megabytes: 50 }, { until, seconds: 6 });
  assert.deepEqual([run.isMet, run.isCut, run.late], [false, false, 6]);

  // An end that was asked for is no gap in the recording.
  const made = await capture(store, address, { headless: true, timeout: 20_000, enough: () => true });
  const gaps = store.all("SELECT what FROM gaps WHERE instance=? AND what IN ('busy', 'timeout')", made);
  assert.deepEqual(gaps, []);
});
