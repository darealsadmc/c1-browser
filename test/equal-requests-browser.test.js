// The same in the browser, see test/equal-requests.test.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { importRecording } from '../src/import.js';
import { skip } from './c1-page.js';
import { desk } from './desk.js';

// Two scripts send the same, with more than a second of work between them that no recorded clock can shorten. The
// second reads the width in another way. After that a script sends the same twice, made of two readings.
const SEND = "{ method: 'POST', body: JSON.stringify({ width }) }";
const FILES = {
  '/': `<!doctype html><title>t</title><link rel=icon href="data:,"><script src=/a.js></script><script src=/b.js></script>
<script src=/c.js></script><script src=/work.js></script>`,
  '/a.js': `function a() { const width = screen.width; fetch('/in', ${SEND}); fetch('/e?q=1', { method: 'POST', body: 'x' }); }`,
  '/b.js': `function b() { const width = screen.availWidth; fetch('/in', ${SEND}); fetch('/e?q=1', { method: 'POST' }); }`,
  '/c.js': `function c() {
  let width = screen.width; fetch('/twice', ${SEND});
  width = screen.availWidth; fetch('/twice', ${SEND}); }`,
  '/work.js': `const list = new Float64Array(1e7); for (let i = 0; i < 1e7; i++) list[i] = (i * 7919) % 1e7;
c(); a(); setTimeout(() => { for (let n = 0; n < 3; n++) list.slice().sort(); b(); }, 100);`,
};
test('the second of two equal requests is explained, whoever sent the first', { skip, timeout: 250_000 }, async (t) => {
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript');
    r.end(FILES[q.url] ?? 'ok');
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
  await capture(store, address, { headless: true, recorded: (made) => fs.copyFileSync(made, file) });
  const recording = String(importRecording(store, file));
  const { events } = await call('events', { recording, kind: 'send', limit: 100 });
  const sent = (to) => events.filter((e) => JSON.stringify(e).includes(to)).map((e) => e.event);
  const readings = (answer) => answer.fields.flatMap((f) => f.made_of.map((m) => m.api));
  const isMadeOf = (answer, made) => assert.deepEqual(readings(answer), made, JSON.stringify(answer));
  const [first, second] = sent('/in');
  assert.ok(second, JSON.stringify(events));
  const began = Date.now();
  const answer = await call('payload', { recording, event: second });
  t.diagnostic(`the second: ${Date.now() - began} ms, notes ${JSON.stringify(answer.notes)}`);
  assert.ok(answer.fields, JSON.stringify(answer));
  isMadeOf(answer, ['Screen.availWidth']);
  const other = await call('payload', { recording, event: first });
  isMadeOf(other, ['Screen.width']);
  assert.deepEqual(answer.fields[0].data, other.fields[0].data, 'the two are equal');
  const empty = await call('payload', { recording, event: sent('/e?q')[1] });
  assert.ok(empty.fields, `an empty one after one with a body: ${JSON.stringify(empty)}`);
  isMadeOf(empty, []); // Its address is written in the script
  await t.test('one short replay showed it', { todo: '#675, needs an engine build' }, () => {
    assert.equal(empty.notes, undefined);
  });
  assert.ok((await call('extract', { recording, event: second })).script, 'extract as well');
  const [one, two] = sent('/twice');
  isMadeOf(await call('payload', { recording, event: one }), ['Screen.width']);
  isMadeOf(await call('payload', { recording, event: two }), ['Screen.availWidth']);
  const code = JSON.stringify(await call('extract', { recording, event: one }));
  assert.ok(/screen\.width|Screen\.width/i.test(code) && !/availWidth/.test(code), code);
});
