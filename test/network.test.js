// Server answers, WebSocket frames and service workers, in captures and in live sessions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { capture } from '../src/capture.js';
import { live } from '../src/live.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const ANSWER = Buffer.from([0, 255, 1, 2, 128, 10]);
const PAGE = `<!doctype html><link rel=icon href="data:,"><title>n</title><script>(async()=>{
const program=await (await fetch('/program',{method:'POST',body:'please'})).text();
const bytes=new Uint8Array(await (await fetch('/bytes')).arrayBuffer()); await fetch('/early?'+encodeURIComponent(program+'|'+bytes.join()));
const ws=new WebSocket('ws://'+location.host+'/socket'); ws.binaryType='arraybuffer';
const got=await new Promise(r=>{ws.onopen=()=>{ws.send('hello \\u4e2d');ws.send(new Uint8Array([1,2,250]))};let n=[];ws.onmessage=m=>{n.push(typeof m.data==='string'?m.data:[...new Uint8Array(m.data)].join());if(n.length===2)r(n)}});
WITH_WORKER
await fetch('/done?'+encodeURIComponent([program,bytes.join(),...got].join('|')));
})()</script>`;
const WORKER = `oninstall=()=>skipWaiting();onactivate=e=>e.waitUntil((async()=>{await clients.claim();await fetch('/fromworker?'+navigator.hardwareConcurrency)})())`;

// Just enough of the WebSocket protocol: answers each message with the same content.
function sockets(server) {
  server.on('upgrade', (q, s) => {
    s.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash(
        'sha1',
      )
        .update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64')}\r\n\r\n`,
    );
    let held = Buffer.alloc(0);
    s.on('error', () => {});
    s.on('data', (d) => {
      held = Buffer.concat([held, d]);
      while (held.length >= 6 && held.length >= 6 + (held[1] & 127)) {
        const n = held[1] & 127,
          mask = held.subarray(2, 6),
          body = Buffer.from(held.subarray(6, 6 + n)).map((b, i) => b ^ mask[i % 4]),
          op = held[0] & 15;
        held = held.subarray(6 + n);
        if (op === 8) {
          s.end();
          return;
        }
        s.write(Buffer.concat([Buffer.from([0x80 | op, n]), body]));
      }
    });
  });
}
async function site(t, worker) {
  const hits = [],
    server = http.createServer((q, r) => {
      hits.push(q.url);
      q.resume();
      if (q.url === '/')
        r.setHeader('content-type', 'text/html').end(
          PAGE.replace(
            'WITH_WORKER',
            worker
              ? "await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; await new Promise(r=>setTimeout(r,500));"
              : '',
          ),
        );
      else if (q.url === '/sw.js') r.setHeader('content-type', 'text/javascript').end(WORKER);
      else if (q.url === '/bytes') r.end(ANSWER);
      else if (q.url === '/program') r.end('VM-PROGRAM-1');
      else r.end('ok');
    });
  sockets(server);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  server.unref();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
    store = new Store(dir);
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { home: `http://127.0.0.1:${server.address().port}`, hits, store };
}
const frames = (store, id) =>
  store
    .all('SELECT * FROM frames WHERE instance=? ORDER BY id', id)
    .map((f) => [f.direction, f.opcode, f.opcode === 1 ? store.get(f.body).toString() : [...store.get(f.body)].join()]);
const FRAMES = [
  ['sent', 1, 'hello 中'],
  ['sent', 2, '1,2,250'],
  ['received', 1, 'hello 中'],
  ['received', 2, '1,2,250'],
];

test('WebSocket text and bytes are recorded in both directions', { timeout: 50000 }, async (t) => {
  const { home, store } = await site(t),
    id = await capture(store, `${home}/`, { headless: true, idle: 700, timeout: 15000 });
  assert.deepEqual(frames(store, id).sort(), FRAMES.toSorted());
  assert.ok(store.search('hello 中').some((h) => h.in === 'ws:sent'));
  assert.deepEqual(store.all('SELECT * FROM gaps WHERE instance=?', id), []);
});

test('a live session keeps what servers answered and can be run again without them', { timeout: 60000 }, async (t) => {
  const { home, hits, store } = await site(t, true),
    view = await live(`${home}/`, { headless: true, store, every: 700 });
  try {
    for (const end = Date.now() + 15000; !hits.some((h) => h.startsWith('/done')) && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    await view.close();
  }
  const { call } = harness(store),
    all = (await call('show', { id: view.instance })).requests,
    by = (p) => all.find((r) => r.url === home + p);
  assert.equal(store.get(by('/program').resp_body).toString(), 'VM-PROGRAM-1');
  assert.equal(store.get(by('/program').req_body).toString(), 'please');
  assert.deepEqual(store.get(by('/bytes').resp_body), ANSWER);
  assert.deepEqual(frames(store, view.instance).sort(), FRAMES.toSorted());
  // From the event to the full request.
  const [e] = (await call('events', { id: view.instance, kind: 'send', text: '/program' })).events;
  assert.equal((await call('why', { event: e.event })).request, by('/program').id);
  // A service worker belongs to the site.
  const o = await call('overview', { id: view.instance }),
    sw = o.site_workers?.find((s) => s.site === home);
  assert.ok(sw, JSON.stringify(o.unknown_page));
  assert.ok(sw.sends.some((h) => h.host === new URL(home).host));
  if (view.recorder)
    assert.ok(sw.takes['Browser and device'].some((x) => x.startsWith('WorkerNavigator.hardwareConcurrency')));
  const before = hits.length,
    [again] = await call('replay', { id: view.instance, headless: true });
  assert.equal(hits.length, before);
  const early = (await call('show', { id: again.id })).requests.find((r) => r.url.includes('/early?'));
  assert.equal(decodeURIComponent(early.url), `${home}/early?VM-PROGRAM-1|0,255,1,2,128,10`);
});
