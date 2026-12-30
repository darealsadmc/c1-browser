// Requests, bodies and pages from the C++ recorder alone. The browser runs without a debugging port, in a window
// outside the screen.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { launchQuiet, testBuild } from '../src/browser.js';
import { captureQuiet } from '../src/capture.js';
import { importRecording } from '../src/import.js';
import { RecordingReader } from '../src/recording.js';
import { Store } from '../src/store.js';

const OURS = testBuild(),
  skip = !fs.existsSync(OURS) && 'needs our own browser build',
  AWAY = ['--window-position=-32000,-32000', '--disable-features=CalculateNativeWinOcclusion'];
const BIG = Buffer.alloc(3_000_000, 'c1 '),
  PACK = { gzip: zlib.gzipSync, br: zlib.brotliCompressSync, zstd: zlib.zstdCompressSync, deflate: zlib.deflateSync };
function setup(t, pages, seen = []) {
  const site = http.createServer((q, r) => {
    const chunks = [];
    q.on('data', (c) => chunks.push(c)).on('end', () => {
      seen.push([q.method, q.url, Buffer.concat(chunks).toString()]);
      const p = pages[q.url];
      if (typeof p === 'function') return p(q, r);
      const [type, body, more] = p ?? ['text/plain', 'ok'];
      r.writeHead(200, { 'content-type': type, ...more });
      r.end(body);
    });
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
    store = new Store(dir),
    before = process.env.C1_BROWSER;
  process.env.C1_BROWSER = OURS;
  t.after(() => {
    site.close();
    site.closeAllConnections();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
    if (before === undefined) delete process.env.C1_BROWSER;
  });
  return new Promise((ok) =>
    site.listen(0, '127.0.0.1', () => ok({ store, dir, seen, site, home: `http://127.0.0.1:${site.address().port}` })),
  );
}

test(
  'a capture without a debugging interface has every body, header and caller',
  { skip, timeout: 60000 },
  async (t) => {
    const { store, home } = await setup(t, {
      '/': [
        'text/html',
        '<!doctype html><title>q</title><link rel=icon href="data:,"><img src="/pic"><iframe src="/inner"></iframe><script src="/a.js"></script>',
      ],
      '/inner': ['text/html', 'inner'],
      '/pic': ['image/gif', Buffer.from('R0lGODlhAQABAAAAACw=', 'base64')],
      '/a.js': [
        'text/javascript',
        `async function load(p,o){return (await fetch(p,o)).text()}
(async()=>{for(const e of ${JSON.stringify(Object.keys(PACK))})await load('/packed-'+e);await load('/big');await load('/from');await load('/up',{method:'POST',body:'sent by hand',headers:{'x-mine':'yes'}});
document.cookie='mine=1';await load('/end?'+navigator.webdriver)})()`,
      ],
      '/big': ['application/octet-stream', BIG],
      '/from': (q, r) => {
        r.writeHead(302, { location: '/to', 'set-cookie': 'hop=1' });
        r.end();
      },
      '/to': ['text/plain', 'arrived', { 'set-cookie': ['a=1', 'b=2'] }],
      ...Object.fromEntries(
        Object.entries(PACK).map(([e, f]) => [
          `/packed-${e}`,
          ['text/plain', f(`hello ${e}`), { 'content-encoding': e }],
        ]),
      ),
    });
    const id = await captureQuiet(store, `${home}/`, { label: 'q', args: AWAY }),
      rows = store.all('SELECT * FROM requests WHERE instance=? AND url LIKE ?', id, `${home}%`),
      row = (p) => {
        const l = rows.filter((r) => r.url === home + p);
        assert.equal(l.length, 1, `${p} ${l.length} times`);
        return l[0];
      };
    const body = (p) => store.get(row(p).resp_body),
      events = store.all('SELECT data FROM events WHERE instance=?', id).map((e) => JSON.parse(e.data)),
      sent = (p) => events.find((e) => e.kind === 'send' && e.url === home + p);
    for (const e of Object.keys(PACK)) assert.equal(body(`/packed-${e}`).toString(), `hello ${e}`, e);
    assert.ok(body('/big').equals(BIG), 'three megabytes, byte for byte');
    assert.equal(store.get(row('/up').req_body).toString(), 'sent by hand');
    assert.equal(JSON.parse(row('/up').req_headers)['x-mine'], 'yes');
    assert.equal(row('/from').status, 302);
    assert.equal(body('/to').toString(), 'arrived');
    assert.match(row('/to').resp_headers, /a=1\\nb=2/);
    for (const p of ['/up', '/big', '/packed-br']) assert.equal(sent(p).stack[0].fn, 'load', p);
    for (const p of ['/', '/pic', '/inner', '/a.js']) assert.ok(!sent(p).stack, `the HTML asked for ${p}`);
    const page = sent('/').page;
    assert.ok(page);
    for (const p of ['/', '/pic', '/up']) assert.equal(sent(p).page, page, `${p} is on the page`);
    assert.equal(sent('/inner').page, page, 'nothing runs in this frame, and still its page is known');
    assert.ok(
      rows.some((r) => r.url === `${home}/end?false`),
      'the page sees no automation',
    );
    assert.ok(events.some((e) => e.kind === 'store' && e.name === 'mine' && e.stored));
    assert.deepEqual(
      ['hop', 'a', 'b'].map((n) =>
        events.some((e) => e.kind === 'store' && e.by === 'server' && e.name === n && e.stored),
      ),
      [true, true, true],
    );
    const bad = store.all('SELECT what, detail FROM gaps WHERE instance=?', id).filter((g) => !/no end/.test(g.detail));
    assert.deepEqual(bad, []);
  },
);

test(
  'everyday browsing is recorded in parts, and only our own oldest parts are removed',
  { skip, timeout: 60000 },
  async (t) => {
    const { store, dir, home } = await setup(t, {
      '/': [
        'text/html',
        `<!doctype html><link rel=icon href="data:,"><script>(async()=>{for(let i=0;i<6;i++)await(await fetch('/big?'+i)).arrayBuffer();await fetch('/last')})()</script>`,
      ],
      ...Object.fromEntries([...Array(6)].map((_, i) => [`/big?${i}`, ['application/octet-stream', BIG]])),
    });
    const folder = path.join(dir, 'recordings');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'mine.txt'), 'keep');
    fs.writeFileSync(path.join(folder, 'c1-20200101-000000-000-00001.c1rec'), Buffer.alloc(9 << 20));
    const run = async (...args) => {
      const had = new Set(fs.readdirSync(folder)),
        b = launchQuiet(`${home}/`, { folder, args: [...AWAY, ...args] });
      await new Promise((r) => setTimeout(r, 6000));
      await b.close();
      return fs
        .readdirSync(folder)
        .filter((f) => !had.has(f))
        .sort()
        .map((f) => path.join(folder, f));
    };
    const all = await run('--c1-record-part-mb=5');
    assert.ok(all.length > 2, `${all.length} parts`);
    assert.ok(
      fs.existsSync(path.join(folder, 'c1-20200101-000000-000-00001.c1rec')),
      'nothing is removed while there is room',
    );
    const id = importRecording(store, all),
      rows = store.all('SELECT * FROM requests WHERE instance=? AND url LIKE ?', id, `${home}/big%`);
    assert.equal(rows.length, 6);
    for (const r of rows) assert.ok(store.get(r.resp_body).equals(BIG), 'a body that lies in two parts is whole');
    assert.equal(store.instance(id).url, `${home}/`);
    await run('--c1-record-part-mb=5', '--c1-record-keep-mb=15');
    const left = fs.readdirSync(folder);
    assert.ok(left.includes('mine.txt'));
    assert.ok(!left.includes('c1-20200101-000000-000-00001.c1rec'), 'the oldest went first');
    assert.ok(left.reduce((n, f) => n + fs.statSync(path.join(folder, f)).size, 0) < 21 << 20);
  },
);

test('clock reads are still counted when V8 has optimised the code', { skip, timeout: 40000 }, async (t) => {
  const page =
    "<!doctype html><link rel=icon href='data:,'><script>function hot(){let m=0;for(let i=0;i<20000;i++)m+=Date.now()>0;return m}let n=0;for(let k=0;k<250;k++)n+=hot();fetch('/done')</script>";
  const { dir, home, seen } = await setup(t, { '/': ['text/html', page] });
  const record = path.join(dir, 'clock.c1rec'),
    browser = launchQuiet(`${home}/`, { record, args: AWAY });
  for (let i = 0; i < 150 && !seen.some(([, url]) => url === '/done'); i++)
    await new Promise((r) => setTimeout(r, 100));
  await browser.close();
  const reads = new RecordingReader()
    .feed(fs.readFileSync(record))
    .filter((r) => r.kind === 'ApiCall' && r.fields.api === 'Date' && r.fields.name === 'now');
  // Totals are written at powers of two, so five million reads show up as the largest power below that.
  assert.equal(Math.max(...reads.map((r) => r.fields.total ?? 0)), 2 ** 22);
});

// A WebSocket server that answers every text message with the same text in capitals.
function echo(site) {
  site.on('upgrade', (q, socket) => {
    const key = createHash('sha1')
      .update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket
      .on('error', () => {})
      .write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`,
      );
    const frame = (opcode, body) =>
      socket.write(
        Buffer.concat([
          body.length < 126
            ? Buffer.from([0x80 | opcode, body.length])
            : Buffer.from([0x80 | opcode, 126, body.length >> 8, body.length & 255]),
          body,
        ]),
      );
    let rest = Buffer.alloc(0);
    socket.on('data', (data) => {
      rest = Buffer.concat([rest, data]);
      while (rest.length >= 6) {
        const long = (rest[1] & 127) === 126,
          size = long ? rest.readUInt16BE(2) : rest[1] & 127,
          at = long ? 8 : 6;
        if (rest.length < at + size) return;
        const body = Buffer.from(rest.subarray(at, at + size).map((b, i) => b ^ rest[at - 4 + (i & 3)]));
        const opcode = rest[0] & 15;
        rest = rest.subarray(at + size);
        if (opcode === 8) {
          frame(8, body);
          socket.end();
          return;
        }
        frame(opcode, opcode === 1 ? Buffer.from(body.toString().toUpperCase()) : body);
      }
    });
  });
}

test('without a debugging interface, everything says what started it', { skip, timeout: 60000 }, async (t) => {
  const FILE = 'x'.repeat(200_000);
  const { store, home, site } = await setup(t, {
    '/': ['text/html', '<!doctype html><title>q</title><link rel=icon href="data:,"><script src="/a.js"></script>'],
    '/w.js': ['text/javascript', "fetch('/fromworker');onmessage=function work(e){postMessage(e.data+1)}"],
    '/late.js': ['text/javascript', "fetch('/bylate')"],
    '/m.js': ['text/javascript', "import '/part.js';fetch('/frommodule')"],
    '/part.js': ['text/javascript', 'export {}'],
    '/a.js': [
      'text/javascript',
      `
function afterTimer(){fetch('/timer');const s=document.createElement('script');s.src='/late.js';document.head.append(s)}
function setIt(){setTimeout(afterTimer,120)}
addEventListener('load',function onLoad(){setIt()});
async function waits(){const r=await fetch('/first');await r.text();fetch('/second')} waits();
const w=new Worker('/w.js');w.onmessage=function gotReply(e){fetch('/reply')};function ask(){w.postMessage(1)} ask();
function hidden(){new Worker(URL.createObjectURL(new Blob(["fetch('"+location.origin+"/fromblob')"])))} hidden();
new Worker('/m.js',{type:'module'});
const x=new XMLHttpRequest();x.onload=function answered(){fetch('/afterxhr')};x.open('GET','/xhr');function send(){x.send()} send();
requestAnimationFrame(function draw(){fetch('/drawn')});
new ResizeObserver(function sized(){fetch('/sized')}).observe(document.documentElement);
let n=0;function again(){if(++n<40)setTimeout(again,1);else fetch('/looped')} again();
const f=new FormData();f.append('a','1');f.append('b',new File(['${FILE}'],'f.txt'));fetch('/file',{method:'POST',body:f});
function talk(){const s=new WebSocket(location.origin.replace('http','ws')+'/ws');s.onopen=function opened(){s.send('hello');s.send(new Uint8Array(300))};let got=0;s.onmessage=function heard(e){if(++got===2){s.close(1000,'bye');fetch('/heard')}}} talk();
setTimeout(function(){fetch('/end')},2500)`,
    ],
  });
  echo(site);
  const id = await captureQuiet(store, `${home}/`, { label: 'why', args: AWAY });
  const events = store.all('SELECT data FROM events WHERE instance=?', id).map((e) => JSON.parse(e.data));
  const said = (path) => {
    const e = events.find((e) => e.kind === 'send' && e.url === home + path);
    assert.ok(e, `${path} was not seen`);
    return [
      e.stack?.at(-1)?.fn,
      ...e.why.map((w) => `${w.what ?? `GAP ${w.gap}`}${w.who ? `: ${w.who.fn}` : ''}`),
    ].join(' < ');
  };
  const first = 'the script ran for the first time: \\(top level\\)';
  const expected = {
    '/timer':
      /^afterTimer < a timer went off < set the timer, first for 120 ms: setIt < called from: onLoad < the "load" event fired/,
    '/bylate':
      /^\(top level\) < the script ran for the first time: \(top level\) < a script had been fetched < put the script into the page: afterTimer < a timer went off/,
    '/second': new RegExp(
      `^waits < Response.text was answered < had asked: waits < Window.fetch was answered < had asked: waits < called from: \\(top level\\) < ${first}`,
    ),
    '/reply': new RegExp(
      `^gotReply < the "message" event fired < a message arrived < sent the message: work < the "message" event fired < a message arrived < sent the message: ask < called from: \\(top level\\) < ${first}`,
    ),
    '/afterxhr': new RegExp(
      `^answered < the "load" event fired < the answer to a request came < sent the request: send < called from: \\(top level\\) < ${first}`,
    ),
    '/drawn': /^draw < the screen was about to redraw < asked to be called then: \(top level\)/,
    '/sized': /^sized < the browser called the page back \(ResizeObserverCallback\)/,
    '/looped': /^again < a timer went off < set the timer, first for 1 ms: again/,
    '/fromworker': new RegExp(`^\\(top level\\) < ${first} < started the worker: \\(top level\\) < ${first}`),
    '/fromblob': new RegExp(
      `^\\(top level\\) < ${first} < started the worker: hidden < called from: \\(top level\\) < ${first}`,
    ),
    '/frommodule': /started the worker: \(top level\)/,
    '/heard': /^heard < the "message" event fired/,
  };
  for (const [path, pattern] of Object.entries(expected)) assert.match(said(path), pattern, path);
  assert.ok(said('/looped').length < 600, 'a timer that sets itself again is one reason, not forty');

  const runs = events.filter((e) => e.kind === 'run' && !e.world),
    times = (fn) => runs.filter((r) => r.who.fn === fn).reduce((n, r) => n + r.count, 0);
  assert.equal(times('again'), 39);
  assert.equal(times('afterTimer'), 1);
  assert.ok(runs.some((r) => r.worker === `${home}/w.js` && r.who.fn === 'work'));

  const upload = store.all('SELECT * FROM requests WHERE instance=? AND url=?', id, `${home}/file`)[0],
    body = store.get(upload.req_body).toString();
  assert.ok(
    body.includes(FILE) && body.includes('name="a"'),
    'a file inside a form is recorded with the rest of the form',
  );
  const ws = events.find((e) => e.method === 'WebSocket');
  assert.equal(ws.stack[0].fn, 'talk');
  assert.equal(ws.status, 101);
  assert.deepEqual(ws.closed, { code: 1000, reason: 'bye' });
  const frames = store
    .all('SELECT * FROM frames WHERE instance=?', id)
    .map((f) => [f.direction, f.opcode, store.get(f.body)]);
  assert.deepEqual(
    frames.filter((f) => f[1] === 1).map((f) => [f[0], f[2].toString()]),
    [
      ['sent', 'hello'],
      ['received', 'HELLO'],
    ],
  );
  assert.deepEqual(
    frames.filter((f) => f[1] === 2).map((f) => [f[0], f[2].length]),
    [
      ['sent', 300],
      ['received', 300],
    ],
  );
});

// Without a debugging interface these cookies name no request. A login or a protection mostly sets its cookie with the
// page itself.
const COOKIES = { skip, timeout: 60000 };
test('a cookie that comes with a page or a frame is told', COOKIES, async (t) => {
  const { store, home } = await setup(t, {
    '/': ['text/html', '<!doctype html><iframe src="/inner"></iframe><img src="/pic">', { 'set-cookie': 'page=1' }],
    '/inner': ['text/html', 'inner', { 'set-cookie': 'frame=1' }],
    '/pic': ['image/gif', '', { 'set-cookie': 'picture=1' }],
  });
  const id = await captureQuiet(store, `${home}/`, { label: 'cookies', args: AWAY });
  const events = store.all('SELECT data FROM events WHERE instance=?', id).map((e) => JSON.parse(e.data));
  const told = events.filter((e) => e.kind === 'store' && e.by === 'server').map((e) => e.name);
  assert.deepEqual(told.sort(), ['frame', 'page', 'picture']);
});

// Found by the verifier: 68 of 69 bodies agreed with the server byte for byte. This one was empty, and no gap said so.
const AGAIN = { skip, timeout: 60000 };
test('a body that a redirect sends again is recorded at the second address too', AGAIN, async (t) => {
  const got = [];
  const { store, home } = await setup(
    t,
    {
      '/': ['text/html', `<!doctype html><script>fetch('/first', { method: 'POST', body: 'goes on' })</script>`],
      '/first': (q, r) => r.writeHead(307, { location: '/second' }).end(),
    },
    got,
  );
  const id = await captureQuiet(store, `${home}/`, { label: 'again', args: AWAY });
  assert.ok(
    got.some(([, url, body]) => url === '/second' && body === 'goes on'),
    'the server got it twice',
  );
  const sql = 'SELECT req_body FROM requests WHERE instance=? AND url=?';
  const [{ req_body: hash }] = store.all(sql, id, `${home}/second`);
  assert.equal(hash && store.get(hash).toString(), 'goes on');
});
