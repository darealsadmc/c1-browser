// The last numbers of the counters in our own browser build: a page that knows how often it called something has to
// find exactly that in the recording.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave, launch } from '../src/browser.js';
import { allCallsIn } from '../src/counts.js';
import { Session } from '../src/session.js';
import { slice } from '../src/slice.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const skip = !ours && 'this browser has no recorder';
const page = (script) => ['text/html', `<!doctype html><title>t</title><body><script>${script}</script>`];
const PAGES = {
  '/': page(`
    for (let i = 0; i < 100; i++) screen.width;
    for (let i = 0; i < 7; i++) screen.height;
    for (let i = 0; i < 5000; i++) devicePixelRatio;
    for (let i = 0; i < 777; i++) document.createElement('b');
    for (let i = 0; i < 1500; i++) Date.now();
    document.body.append(Object.assign(document.createElement('iframe'), { src: '/frame' }));
    const w = new Worker('/w.js');
    w.onmessage = () => {
      w.terminate();
      for (let i = 0; i < 20; i++) screen.width;
      setTimeout(() => fetch('/done'), 1500);
    };`),
  '/frame': page('for (let i = 0; i < 33; i++) screen.width'),
  '/w.js': [
    'text/javascript',
    'for (let i = 0; i < 300; i++) navigator.platform; postMessage(0); for (;;) navigator.language',
  ],
};

async function visit(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-counts-'));
  const file = path.join(dir, 'run.c1rec');
  const done = Promise.withResolvers();
  const site = http.createServer((q, r) => {
    const [type, body] = PAGES[q.url] ?? ['text/plain', 'ok'];
    r.setHeader('content-type', type);
    r.end(body);
    if (q.url === '/done') done.resolve();
  });
  await new Promise((ok) => {
    site.listen(0, '127.0.0.1', ok);
  });
  site.unref();
  t.after(() => {
    site.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const browser = await launch({ headless: true, record: file });
  const home = `http://127.0.0.1:${site.address().port}`;
  try {
    await browser.cdp.send('Target.createTarget', { url: `${home}/` });
    const late = AbortSignal.timeout(40000);
    late.onabort = () => done.reject(new Error('the page did not finish'));
    await done.promise;
    // The browser ends page processes at once, and that request was a call too.
    await new Promise((ok) => setTimeout(ok, 1500));
  } finally {
    await browser.close();
  }
  const session = new Session();
  session.feed(fs.readFileSync(file));
  session.end();
  return { session, home };
}

test('the recording has the true number of calls, by page, frame and worker', { skip, timeout: 90000 }, async (t) => {
  const { session, home } = await visit(t);
  assert.deepEqual(session.problems, []);
  assert.deepEqual([...session.least], [], 'no process ended with numbers it had not written');

  const mine = session.totals.filter((n) => !n.world);
  const counted = (name, where) =>
    mine.filter((n) => n.name === name && n.url === `${home}${where}`).reduce((sum, i) => sum + i.n, 0);
  assert.equal(counted('Screen.width', '/'), 120);
  assert.equal(counted('Screen.width', '/frame'), 33);
  assert.equal(counted('Screen.height', '/'), 7);
  assert.equal(counted('Window.devicePixelRatio', '/'), 5000);
  assert.equal(counted('Document.createElement', '/'), 778, '777 and the frame');
  assert.equal(counted('Date.now', '/'), 1500);
  assert.equal(counted('WorkerNavigator.platform', '/w.js'), 300);
  assert.ok(
    counted('WorkerNavigator.language', '/w.js') > 0,
    'a worker that is ended while it runs still says its number',
  );

  const { items } = session;
  const [zero] = items.map((i) => i.at).sort((a, b) => a - b);
  const { rows } = slice({ items, totals: mine, least: session.least, uploads: new Map(), zero, site: home }, 'apis');
  const row = (api) => {
    const { calls, calls_are, calls_with_caller: known } = rows.find((r) => r.api === api);
    return [calls, calls_are, known];
  };
  assert.deepEqual(row('Screen.width'), [153, 'exact', 153]);
  // Up to build 52 the lines of the first 2,000 calls are known. Later each line has a share of its own.
  const [calls, areExact, known] = row('Window.devicePixelRatio');
  assert.deepEqual([calls, areExact], [5000, 'exact']);
  assert.ok(known >= 2000 && known <= 5000, `${known} calls with a line`);
  // Each line by itself: 100 in the first loop, 20 in the second.
  const lines = Map.groupBy(
    items.filter((i) => i.name === 'Screen.width'),
    (i) => `${i.who.url}:${i.who.line}`,
  );
  assert.deepEqual(
    [...lines.values()].map((l) => allCallsIn(l)).sort((a, b) => a - b),
    [20, 33, 100],
  );
});
