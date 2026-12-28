// A replayed page is given every value it was given before. Needs a build that keeps answers; an older browser skips
// this, but the one that C1_BROWSER names has to pass.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launch } from '../src/browser.js';
import { capture } from '../src/capture.js';
import { pieces, tell } from '../src/replay.js';
import { Store } from '../src/store.js';
import { compareReplay, readTapes } from '../src/tape.js';

const WORKER = `
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  postMessage({ now: performance.now(), date: Date.now(), random: Math.random(), bytes: [...bytes], uuid: crypto.randomUUID() });`;

// Collects what differs from visit to visit, each in its own way, and sends it.
const PAGE = `<!doctype html><title>replay</title><canvas id=c width=40 height=20></canvas><script>
const out = {};
out.date = [Date.now(), new Date().getTime(), +new Date(Date.now())];
out.random = Array.from({ length: 70 }, () => Math.random());
out.origin = performance.timeOrigin;
out.bytes = [...crypto.getRandomValues(new Uint32Array(5))];
out.uuid = crypto.randomUUID();
out.zone = [new Date(0).getTimezoneOffset(), Intl.DateTimeFormat().resolvedOptions().timeZone, new Date().toLocaleString()];
if (window.Temporal) out.temporal = String(Temporal.Now.instant());
out.machine = [navigator.userAgent, navigator.hardwareConcurrency, screen.width, innerWidth, devicePixelRatio];
// Waits the way protection code does: the number of rounds is chance.
const begin = performance.now();
let rounds = 0;
while (performance.now() - begin < 20) rounds++;
out.rounds = rounds;
const g = c.getContext('2d');
g.font = '15px serif';
g.fillText('replay', 2, 14);
g.fillStyle = 'rgb(' + Math.floor(Math.random() * 255) + ',1,2)';
g.fillRect(30, 0, 9, 9);
out.canvas = c.toDataURL();
out.pixels = [...g.getImageData(0, 0, 40, 20).data].reduce((n, v) => (n * 31 + v) % 1e9, 7);
out.box = JSON.stringify([c.getBoundingClientRect().width, c.offsetTop]);
const worker = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(WORKER)}])));
const wait = [
  new Promise(r => { worker.onmessage = e => { out.worker = e.data; out.stamp = e.timeStamp; r(); }; }),
  new Promise(r => requestAnimationFrame(t => { out.frame = t; r(); })),
  new Promise(r => setTimeout(() => { out.timer = performance.now(); r(); }, 30)),
];
Promise.all(wait).then(() => {
  // EXTRA
  return fetch('/result', { method: 'POST', body: JSON.stringify(out) });
});
</script>`;

async function site(t) {
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/plain');
    r.end(q.url === '/' ? PAGE : 'ok');
  });
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r);
  });
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/`;
}

const options = { headless: true, idle: 700, timeout: 20000 };
const settings = (store, id) => JSON.parse(store.instance(id).config);
const sent = (store, id) => {
  const [r] = store.all("SELECT req_body FROM requests WHERE instance=? AND method='POST'", id);
  assert.ok(r, 'the page sent its result');
  return JSON.parse(store.get(r.req_body));
};
// The saved page with other code in one place, as if the site had changed it.
function changed(store, id, code) {
  const [r] = store.all("SELECT id FROM requests WHERE instance=? AND type='Document'", id);
  store.update('requests', r.id, { resp_body: store.put(Buffer.from(PAGE.replace('// EXTRA', code))) });
}

test('replay with recorded answers', { timeout: 240000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const url = await site(t);
  const first = await capture(store, url, options);
  const config = settings(store, first);
  if (!config.exact && !process.env.C1_BROWSER) {
    t.skip('this browser does not keep answers');
    return;
  }
  assert.ok(config.exact, 'the recording holds every answer');
  const before = sent(store, first);
  const replay = async () => {
    const id = await capture(store, url, { ...options, replay: store.instance(first) });
    return { given: sent(store, id), report: settings(store, id).replay };
  };

  await t.test('the page computes the same, down to the last bit', async () => {
    const { given, report } = await replay();
    assert.deepEqual(given, before);
    assert.equal(report.real, 0, tell(report).join('\n'));
    assert.equal(report.first, undefined, tell(report).join('\n'));
  });

  await t.test('another visit without a replay differs, so the browser changes nothing by itself', async () => {
    const other = sent(store, await capture(store, url, options));
    for (const key of ['date', 'random', 'origin', 'bytes', 'uuid', 'worker', 'frame']) {
      assert.notDeepEqual(other[key], before[key], key);
    }
  });

  await t.test('code that asks more often gets real values, and that is said', async () => {
    changed(store, first, 'out.more = [crypto.randomUUID(), navigator.maxTouchPoints];');
    const { given, report } = await replay();
    assert.notEqual(given.more[0], before.uuid);
    assert.equal(report.same, false);
    const found = report.divergences.map((d) => [d.api, d.type]);
    assert.deepEqual(found, [
      ['Crypto.randomUUID', 3],
      ['Navigator.get maxTouchPoints', 2],
    ]);
    assert.match(report.first.who.url, /^http/);
    assert.ok(report.first.who.line > 1);
  });

  await t.test('a clock goes on when its recorded readings are used up', async () => {
    changed(
      store,
      first,
      'const t = performance.now(); while (performance.now() - t < 50); out.waited = performance.now() - t;',
    );
    const { given, report } = await replay();
    assert.ok(given.waited >= 50 && given.waited < 5000, String(given.waited));
    assert.equal(report.first.api, 'Performance.now');
  });

  await t.test('nothing is replayed by a browser that can reach servers', async () => {
    const [tape, record] = ['tape.c1rec', 'open.c1rec'].map((name) => path.join(dir, name));
    fs.writeFileSync(tape, store.get(config.tape));
    const browser = await launch({ headless: true, record, args: [`--c1-replay=${tape}`] });
    await browser.close();
    const report = compareReplay(readTapes(fs.readFileSync(tape)), pieces(record));
    assert.equal(report.same, false);
    assert.match(report.problems.join('\n'), /can reach servers/);
  });
});
