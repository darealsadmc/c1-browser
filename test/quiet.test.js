// Requests, bodies and pages from the C++ recorder alone. The browser runs without a debugging port, in a window outside the screen.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { launchQuiet } from '../src/browser.js';
import { captureQuiet } from '../src/capture.js';
import { importRecording } from '../src/import.js';
import { RecordingReader } from '../src/recording.js';
import { Store } from '../src/store.js';

const OURS = process.env.C1_BROWSER ?? 'C:\\src\\c1\\browser\\brave.exe', skip = !fs.existsSync(OURS) && 'needs our own browser build', AWAY = ['--window-position=-32000,-32000', '--disable-features=CalculateNativeWinOcclusion'];
const BIG = Buffer.alloc(3_000_000, 'c1 '), PACK = { gzip: zlib.gzipSync, br: zlib.brotliCompressSync, zstd: zlib.zstdCompressSync, deflate: zlib.deflateSync };
function setup(t, pages, seen = []) {
  const site = http.createServer((q, r) => {
    const chunks = []; q.on('data', c => chunks.push(c)).on('end', () => {
      seen.push([q.method, q.url, Buffer.concat(chunks).toString()]); const p = pages[q.url]; if (typeof p === 'function') return p(q, r);
      const [type, body, more] = p ?? ['text/plain', 'ok']; r.writeHead(200, { 'content-type': type, ...more }); r.end(body); });
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')), store = new Store(dir), before = process.env.C1_BROWSER; process.env.C1_BROWSER = OURS;
  t.after(() => { site.close(); site.closeAllConnections(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); if (before === undefined) delete process.env.C1_BROWSER; });
  return new Promise(ok => site.listen(0, '127.0.0.1', () => ok({ store, dir, seen, home: `http://127.0.0.1:${site.address().port}` })));
}

test('a capture without a debugging interface has every body, header and caller', { skip, timeout: 60000 }, async t => {
  const { store, home } = await setup(t, {
    '/': ['text/html', '<!doctype html><title>q</title><link rel=icon href="data:,"><img src="/pic"><iframe src="/inner"></iframe><script src="/a.js"></script>'], '/inner': ['text/html', 'inner'], '/pic': ['image/gif', Buffer.from('R0lGODlhAQABAAAAACw=', 'base64')],
    '/a.js': ['text/javascript', `async function load(p,o){return (await fetch(p,o)).text()}
(async()=>{for(const e of ${JSON.stringify(Object.keys(PACK))})await load('/packed-'+e);await load('/big');await load('/from');await load('/up',{method:'POST',body:'sent by hand',headers:{'x-mine':'yes'}});
document.cookie='mine=1';await load('/end?'+navigator.webdriver)})()`],
    '/big': ['application/octet-stream', BIG], '/from': (q, r) => { r.writeHead(302, { location: '/to', 'set-cookie': 'hop=1' }); r.end(); }, '/to': ['text/plain', 'arrived', { 'set-cookie': ['a=1', 'b=2'] }],
    ...Object.fromEntries(Object.entries(PACK).map(([e, f]) => [`/packed-${e}`, ['text/plain', f(`hello ${e}`), { 'content-encoding': e }]])),
  });
  const id = await captureQuiet(store, `${home}/`, { label: 'q', args: AWAY }), rows = store.all('SELECT * FROM requests WHERE instance=? AND url LIKE ?', id, `${home}%`), row = p => { const l = rows.filter(r => r.url === home + p); assert.equal(l.length, 1, `${p} ${l.length} times`); return l[0]; };
  const body = p => store.get(row(p).resp_body), events = store.all('SELECT data FROM events WHERE instance=?', id).map(e => JSON.parse(e.data)), sent = p => events.find(e => e.kind === 'send' && e.url === home + p);
  for (const e of Object.keys(PACK)) assert.equal(body(`/packed-${e}`).toString(), `hello ${e}`, e);
  assert.ok(body('/big').equals(BIG), 'three megabytes, byte for byte'); assert.equal(store.get(row('/up').req_body).toString(), 'sent by hand'); assert.equal(JSON.parse(row('/up').req_headers)['x-mine'], 'yes');
  assert.equal(row('/from').status, 302); assert.equal(body('/to').toString(), 'arrived'); assert.match(row('/to').resp_headers, /a=1\\nb=2/);
  for (const p of ['/up', '/big', '/packed-br']) assert.equal(sent(p).stack[0].fn, 'load', p); for (const p of ['/', '/pic', '/inner', '/a.js']) assert.ok(!sent(p).stack, `the HTML asked for ${p}`);
  const page = sent('/').page; assert.ok(page); for (const p of ['/', '/pic', '/up']) assert.equal(sent(p).page, page, `${p} is on the page`);
  assert.ok(!sent('/inner').page && sent('/inner').why.some(w => /page is not known/.test(w.gap ?? '')), 'nothing runs in this frame, so its page is said to be unknown');
  assert.ok(rows.some(r => r.url === `${home}/end?false`), 'the page sees no automation');
  assert.ok(events.some(e => e.kind === 'store' && e.name === 'mine' && e.stored)); assert.deepEqual(['hop', 'a', 'b'].map(n => events.some(e => e.kind === 'store' && e.by === 'server' && e.name === n && e.stored)), [true, true, true]);
  const bad = store.all('SELECT what, detail FROM gaps WHERE instance=?', id).filter(g => !/no end/.test(g.detail)); assert.deepEqual(bad, []);
});

test('everyday browsing is recorded in parts, and only our own oldest parts are removed', { skip, timeout: 60000 }, async t => {
  const { store, dir, home } = await setup(t, { '/': ['text/html', `<!doctype html><link rel=icon href="data:,"><script>(async()=>{for(let i=0;i<6;i++)await(await fetch('/big?'+i)).arrayBuffer();await fetch('/last')})()</script>`], ...Object.fromEntries([...Array(6)].map((_, i) => [`/big?${i}`, ['application/octet-stream', BIG]])) });
  const folder = path.join(dir, 'recordings'); fs.mkdirSync(folder); fs.writeFileSync(path.join(folder, 'mine.txt'), 'keep'); fs.writeFileSync(path.join(folder, 'c1-20200101-000000-000-00001.c1rec'), Buffer.alloc(9 << 20));
  const run = async (...args) => { const had = new Set(fs.readdirSync(folder)), b = launchQuiet(`${home}/`, { folder, args: [...AWAY, ...args] }); await new Promise(r => setTimeout(r, 6000)); await b.close(); return fs.readdirSync(folder).filter(f => !had.has(f)).sort().map(f => path.join(folder, f)); };
  const all = await run('--c1-record-part-mb=5'); assert.ok(all.length > 2, `${all.length} parts`); assert.ok(fs.existsSync(path.join(folder, 'c1-20200101-000000-000-00001.c1rec')), 'nothing is removed while there is room');
  const id = importRecording(store, all), rows = store.all('SELECT * FROM requests WHERE instance=? AND url LIKE ?', id, `${home}/big%`); assert.equal(rows.length, 6); for (const r of rows) assert.ok(store.get(r.resp_body).equals(BIG), 'a body that lies in two parts is whole'); assert.equal(store.instance(id).url, `${home}/`);
  await run('--c1-record-part-mb=5', '--c1-record-keep-mb=15'); const left = fs.readdirSync(folder); assert.ok(left.includes('mine.txt')); assert.ok(!left.includes('c1-20200101-000000-000-00001.c1rec'), 'the oldest went first');
  assert.ok(left.reduce((n, f) => n + fs.statSync(path.join(folder, f)).size, 0) < 21 << 20);
});

test('clock reads are still counted when V8 has optimised the code', { skip, timeout: 40000 }, async t => {
  const page = "<!doctype html><link rel=icon href='data:,'><script>function hot(){let m=0;for(let i=0;i<20000;i++)m+=Date.now()>0;return m}let n=0;for(let k=0;k<250;k++)n+=hot();fetch('/done')</script>";
  const { dir, home, seen } = await setup(t, { '/': ['text/html', page] });
  const record = path.join(dir, 'clock.c1rec'), browser = launchQuiet(`${home}/`, { record, args: AWAY });
  for (let i = 0; i < 150 && !seen.some(([, url]) => url === '/done'); i++) await new Promise(r => setTimeout(r, 100));
  await browser.close();
  const reads = new RecordingReader().feed(fs.readFileSync(record)).filter(r => r.kind === 'ApiCall' && r.fields.api === 'Date' && r.fields.name === 'now');
  // Totals are written at powers of two, so five million reads show up as the largest power below that.
  assert.equal(Math.max(...reads.map(r => r.fields.total ?? 0)), 2 ** 22);
});
