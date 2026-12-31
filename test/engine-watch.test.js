// What becomes of a cookie, messages that take the long way round, requests that start later, and no pause in the
// trace. Skipped where there is no build of ours.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { launch, testBuild } from '../src/browser.js';
import { live } from '../src/live.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const OURS = testBuild();
const skip = fs.existsSync(OURS) ? false : 'our browser build is not on this computer';
async function ours(f) {
  const before = process.env.C1_BROWSER;
  process.env.C1_BROWSER = OURS;
  try {
    return await f();
  } finally {
    if (before === undefined) delete process.env.C1_BROWSER;
    else process.env.C1_BROWSER = before;
  }
}

async function visit(t, pages, seconds = 3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
    store = new Store(dir),
    done = Promise.withResolvers();
  const site = http.createServer((q, r) => {
    const [type, body, cookies] = pages[q.url] ?? ['text/plain', 'ok'];
    r.setHeader('content-type', type);
    if (cookies) r.setHeader('set-cookie', cookies);
    r.end(body);
    if (q.url === '/done') done.resolve();
  });
  await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
  site.unref();
  t.after(() => {
    site.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const home = `http://127.0.0.1:${site.address().port}`,
    view = await ours(() => live(`${home}/`, { headless: true, store }));
  try {
    await Promise.race([
      done.promise,
      new Promise((_, no) => setTimeout(no, 20000, new Error('the page did not finish')).unref()),
    ]);
    await new Promise((r) => setTimeout(r, seconds * 1000));
  } finally {
    await view.close();
  }
  return {
    home,
    store,
    id: view.instance,
    problems: [...view.problems.keys()],
    items: store.all('SELECT data FROM events ORDER BY item').map((r) => JSON.parse(r.data)),
  };
}

test('every cookie says whether it was stored, and if not, why', { skip, timeout: 60000 }, async (t) => {
  const { items, home, store, id } = await visit(t, {
    '/': [
      'text/html',
      '<!doctype html><script src="/a.js"></script>',
      ['kept=server; HttpOnly', 'far=1; Domain=other.example', 'plain=1; Path=/'],
    ],
    '/a.js': [
      'text/javascript',
      `function put(text){document.cookie=text}
put('good=1');put('kept=script');put('mine=1; HttpOnly');put('foreign=1; domain=other.example');put('__Host-x=1');put('long='+'x'.repeat(5000));put('good=2');
(async()=>{await cookieStore.set('later','1').catch(()=>{});await cookieStore.delete('good').catch(()=>{});fetch('/done')})()`,
    ],
  });
  const of = (name, by = 'script') => items.filter((i) => i.kind === 'store' && i.name === name && i.by === by),
    only = (name, by) => {
      const l = of(name, by);
      assert.equal(l.length, 1, `${name} by ${by ?? 'script'}: ${JSON.stringify(l)}`);
      return l[0];
    };
  for (const [name, why] of [
    ['kept', /HttpOnly cookie of that name/],
    ['mine', /may not set an HttpOnly/],
    ['foreign', /for that domain/],
    ['__Host-x', /__Host-/],
    ['long', /4096/],
  ]) {
    const c = only(name);
    assert.equal(c.refused, true, name);
    assert.equal(c.stored, false);
    assert.match(c.because, why);
    assert.equal(c.who.fn, 'put');
    assert.equal(c.who.url, `${home}/a.js`);
  }
  assert.deepEqual(
    of('good').map((c) => [c.stored, c.removes, c.api]),
    [
      [true, false, 'document.cookie'],
      [true, true, 'cookieStore.delete'],
    ],
  );
  assert.equal(of('good')[0].count, 2);
  assert.equal(only('later').stored, true);
  const kept = only('kept', 'server');
  assert.deepEqual([kept.stored, kept.httpOnly, kept.url], [true, true, `${home}/`]);
  assert.ok(kept.page);
  assert.ok(kept.request);
  assert.equal(only('plain', 'server').stored, true);
  assert.match(only('far', 'server').because, /for that domain/);
  assert.ok(
    items.every((i) => i.kind !== 'store' || !JSON.stringify(i).includes('xxxxx')),
    'values stay in the recording',
  );
  const { call } = harness(store, { typed: true }),
    said = (await call('events', { id, kind: 'store', text: 'refused' })).events;
  assert.equal(said.length, 6);
  assert.deepEqual([...new Set(said.map((e) => e.outcome))], ['refused']);
  assert.ok(
    said.every((e) => typeof e.refused_because === 'string'),
    "the reason is ours, not the page's",
  );
});

test(
  'broadcasts and messages of a service worker are followed to whoever hears them',
  { skip, timeout: 60000 },
  async (t) => {
    const { items } = await visit(t, {
      '/': [
        'text/html',
        `<!doctype html><script>
const heard=new Set(),note=x=>{heard.add(x);if(heard.size===4)fetch('/done')};
const a=new BroadcastChannel('c'),b=new BroadcastChannel('c'),deaf=new BroadcastChannel('c');b.onmessage=e=>note('b '+e.data);
const w=new Worker('/w.js');w.onmessage=e=>note(e.data);
navigator.serviceWorker.onmessage=e=>note('client '+e.data);
function shout(){a.postMessage('to all')}
function ask(s){s.postMessage('ping')}
setTimeout(shout,700);
navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready).then(r=>ask(r.active));
setTimeout(()=>note('time'),1500);
</script>`,
      ],
      '/w.js': [
        'text/javascript',
        "new BroadcastChannel('c').onmessage=function inWorker(e){postMessage('worker '+e.data)}",
      ],
      '/sw.js': ['text/javascript', "onmessage=function inService(e){e.source.postMessage('pong '+e.data)}"],
    });
    const m = items.filter((i) => i.kind === 'message'),
      got = (name) => m.filter((i) => i.how === 'received' && i.name === name);
    const casts = got('BroadcastChannel.onmessage');
    assert.equal(m.filter((i) => i.how === 'sent' && i.name === 'BroadcastChannel.postMessage').length, 1);
    assert.equal(casts.length, 2, 'the page and the worker, but not the channel nobody listens to');
    for (const c of casts) {
      assert.equal(c.from.who.fn, 'shout');
      assert.match(c.value, /to all/);
    }
    assert.equal(casts.filter((c) => c.worker).length, 1);
    const [ping] = got('ServiceWorkerGlobalScope.onmessage');
    assert.equal(ping.from.who.fn, 'ask');
    assert.match(ping.value, /ping/);
    assert.match(ping.worker, /sw\.js$/);
    const [pong] = got('ServiceWorkerContainer.onmessage');
    assert.equal(pong.from.who.fn, 'inService');
    assert.match(pong.value, /pong ping/);
  },
);

test(
  'requests that start after the script is gone still name everybody who asked',
  { skip, timeout: 60000 },
  async (t) => {
    const WAYS = {
      frame: "document.body.append(Object.assign(document.createElement('iframe'),{src:'/r/frame'}))",
      worker: "new Worker('/r/worker')",
      events: "new EventSource('/r/events')",
      module: "import('/r/module')",
      image: "document.body.style.backgroundImage='url(/r/image)'",
      sheet:
        "document.head.append(Object.assign(document.createElement('style'),{textContent:'html{background:url(/r/sheet)}'}))",
      font: "document.head.append(Object.assign(document.createElement('style'),{textContent:'@font-face{font-family:z;src:url(/r/font)}p{font-family:z}'}));document.body.append(Object.assign(document.createElement('p'),{textContent:'x'}))",
      face: "new FontFace('q','url(/r/face)').load().catch(()=>{})",
      form: "const f=document.createElement('form');f.method='post';f.action='/r/form';f.target='t';document.body.append(f);f.submit()",
      move: "document.querySelector('iframe[name=u]').contentWindow.location.href='/r/move#part'",
      away: "location.href='/r/away'",
    };
    const code = Object.entries(WAYS)
      .map(([k, c], i) => `function ask_${k}(){${c}}\nsetTimeout(function later(){ask_${k}()},${300 + i * 80});`)
      .join('\n');
    const { items } = await visit(
      t,
      {
        '/': [
          'text/html',
          '<!doctype html><style>b{background:url(/h/image)}</style><body><b>x</b><iframe name=t></iframe><iframe name=u src="/h/frame"></iframe><script src="/a.js"></script>',
        ],
        '/a.js': ['text/javascript', code],
        '/r/module': ['text/javascript', "import '/r/inner'"],
        '/r/inner': ['text/javascript', ''],
        '/r/worker': ['text/javascript', ''],
        '/h/frame': ['text/html', 'x'],
        '/r/away': ['text/html', "<script>fetch('/done')</script>"],
      },
      1.5,
    );
    const of = (p) => {
      const l = items.filter((i) => i.kind === 'send' && new URL(i.url).pathname === p);
      assert.equal(l.length, 1, `${p}: ${JSON.stringify(l.map((i) => i.url))}`);
      return l[0];
    };
    assert.deepEqual(
      Object.fromEntries(Object.keys(WAYS).map((k) => [k, (of(`/r/${k}`).stack ?? []).map((f) => f.fn)])),
      Object.fromEntries(Object.keys(WAYS).map((k) => [k, [`ask_${k}`, 'later']])),
    );
    const inner = of('/r/inner');
    assert.match(inner.who.url, /\/r\/module$/);
    assert.equal(inner.who.line, 1);
    assert.doesNotMatch(of('/r/face').why[0].what, /HTML/, 'a script asked, not the HTML');
    for (const p of ['/h/frame', '/h/image', '/']) assert.ok(!of(p).stack?.length, `no script asked for ${p}`);
  },
);

test('a new page process does not hold up the trace', { skip, timeout: 40000 }, async (t) => {
  const b = await ours(() => launch({ headless: true }));
  t.after(() => b.close());
  let done;
  b.cdp.onEvent((m) => {
    if (m === 'Tracing.tracingComplete') done();
  });
  for (let i = 0; i < 3; i++) {
    await b.cdp.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { includedCategories: ['devtools.timeline'], excludedCategories: ['*'] },
    });
    await b.cdp.send('Target.createTarget', { url: `data:text/html,<script>setInterval(()=>1,${50 + i})</script>` });
    await new Promise((r) => setTimeout(r, 700));
    const began = performance.now(),
      ended = new Promise((r) => {
        done = r;
      });
    await b.cdp.send('Tracing.end');
    await ended;
    assert.ok(performance.now() - began < 3000, `round ${i} took ${Math.round(performance.now() - began)} ms`);
  }
});

// Found by the verifier: whoever asks for the size of something next is named instead.
const STYLES = { skip, timeout: 60000, todo: 'Callers of delayed requests' };
test('a style image names the script that set it, not the one that measured afterwards', STYLES, async (t) => {
  const { items } = await visit(t, {
    '/': ['text/html', '<!doctype html><body><script src="/a.js"></script>'],
    '/a.js': [
      'text/javascript',
      `function sets(){document.body.style.background='url(/style)'}
function measures(){return document.body.offsetWidth}
sets();measures();setTimeout(()=>fetch('/done'),500)`,
    ],
  });
  const image = items.find((i) => i.kind === 'send' && i.url.endsWith('/style'));
  assert.equal(image.who.fn, 'sets');
});
