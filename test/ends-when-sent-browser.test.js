// The same in the browser: a page with a timer that never ends, see test/ends-when-sent.test.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { importRecording } from '../src/import.js';
import { traceRun } from '../src/trace-run.js';
import { skip } from './c1-page.js';
import { desk } from './desk.js';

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
