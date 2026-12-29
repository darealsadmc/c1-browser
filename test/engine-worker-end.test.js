// The last moments of a worker: when it is ended in the middle of its work, the recording has every answer it got.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave, launch } from '../src/browser.js';
import { readRun } from '../src/replay.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const ROUNDS = 5;
// The worker counts in memory it shares with the page, after each answer. The page ends each one after another time.
const WORKER = `onmessage = ({ data }) => {
  const done = new Int32Array(data);
  for (;;) { performance.now(); Atomics.add(done, 0, 1); }
};`;
const PAGE = `<!doctype html><title>t</title><script>(async () => {
  const counts = [];
  for (let i = 0; i < ${ROUNDS}; i++) {
    const shared = new SharedArrayBuffer(4), w = new Worker('/w.js?' + i);
    w.postMessage(shared);
    const count = () => Atomics.load(new Int32Array(shared), 0);
    // On a busy computer it can take long to start. One that never ran has nothing to lose.
    while (count() < 1000) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 150 + 37 * i));
    w.terminate();
    // A busy worker goes on until the browser loses its patience, two seconds later.
    for (let before = -1; before !== count(); ) {
      before = count();
      await new Promise((r) => setTimeout(r, 400));
    }
    counts.push(count());
  }
  fetch('/done?' + counts);
})()</script>`;

test(
  'no answer of a worker is missing when the page ends it',
  { skip: !ours && 'this browser has no recorder', timeout: 90000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-worker-'));
    const done = Promise.withResolvers();
    const server = http.createServer((q, r) => {
      r.setHeader('cross-origin-opener-policy', 'same-origin');
      r.setHeader('cross-origin-embedder-policy', 'require-corp');
      r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript');
      r.end(q.url === '/' ? PAGE : WORKER);
      if (q.url.startsWith('/done')) done.resolve(q.url.split('?')[1].split(',').map(Number));
    });
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    server.unref();
    t.after(() => {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const file = path.join(dir, 'run.c1rec');
    const browser = await launch({ headless: true, record: file });
    let counts;
    try {
      await browser.cdp.send('Target.createTarget', { url: `http://127.0.0.1:${server.address().port}/` });
      counts = await done.promise;
    } finally {
      await browser.close();
    }
    const { realms } = readRun(file);
    const kept = counts.map((_, i) => {
      const realm = realms.find((r) => r.url.endsWith(`/w.js?${i}`));
      assert.ok(realm, `worker ${i} was told ${counts[i]} answers and is not in the recording`);
      return realm.apis.get('Performance.now').reduce((sum, run) => sum + run.count, 0);
    });
    for (const [i, n] of counts.entries()) {
      assert.ok(n > 1000, `the worker worked: ${n}`);
      // It may have been ended between an answer and counting it.
      assert.ok(kept[i] - n === 0 || kept[i] - n === 1, `worker ${i} was told ${n} answers, ${kept[i]} are kept`);
    }
  },
);
