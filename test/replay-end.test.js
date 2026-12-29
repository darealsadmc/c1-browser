// When a replay counts as over: soon for a page that has nothing more to do, and never while a script is at work.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { soonestEnd } from '../src/trace-run.js';

test('how long a replay has to be quiet comes from the pauses of the recording', (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  const sessionWith = (...times) => {
    const id = store.insert('instances', { label: '', url: 'https://a.example/', started: new Date(0).toISOString() });
    store.saveEvents(
      id,
      times.map((at, n) => ({ id: n + 1, at })),
    );
    return soonestEnd(store, id);
  };
  assert.equal(sessionWith(), 4000, 'nothing is known');
  assert.equal(sessionWith(5), 4000, 'nothing is known');
  assert.equal(sessionWith(5, 20, 90), 1000);
  assert.equal(sessionWith(5, 605, 610), 2300);
  assert.equal(sessionWith(610, 5, 605), 2300, 'in any order');
  assert.equal(sessionWith(5, 9000), 4000, 'never longer than before');
});

const PAGES = {
  '/quiet': '<title>q</title><script>fetch("/x")</script>',
  // Nothing is asked and nothing written for as long as the loop runs.
  '/busy': `<title>b</title><script>addEventListener('load', () => setTimeout(() => {
    const until = performance.now() + 3000; while (performance.now() < until); fetch('/late');
  }, 50));</script>`,
};
test('a quiet page is over soon, and one that calculates is not', { timeout: 90000 }, async (t) => {
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/html');
    r.end(PAGES[q.url] ?? 'ok');
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  const store = Store.temporary();
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.remove();
  });
  const how = { headless: true, idle: 20000, soonest: 600, timeout: 40000 };
  for (const page of Object.keys(PAGES)) {
    const begun = Date.now();
    const id = await capture(store, `http://127.0.0.1:${server.address().port}${page}`, how);
    const took = Date.now() - begun;
    assert.ok(took < 20000, `${page} took ${took} ms, so nobody noticed that its threads are free`);
    const urls = store.all('SELECT url FROM requests WHERE instance=?', id).map((r) => new URL(r.url).pathname);
    assert.ok(urls.includes(page === '/busy' ? '/late' : '/x'), `${page}: ${urls}`);
  }
});
