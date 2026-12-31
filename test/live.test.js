import { arrivals } from './arrivals.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { live } from '../src/live.js';
import { openSaved } from '../src/screen.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const PAGES = {
  '/': ['text/html', '<!doctype html><title>shop</title><script src="/a.js"></script>'],
  '/a.js': [
    'text/javascript',
    `function readDevice(){var c=document.createElement('canvas');c.getContext('2d').fillText('x',1,1);return navigator.hardwareConcurrency+c.toDataURL().length}
function later(){var v=readDevice();document.cookie='mine=1';fetch('/collect',{method:'POST',body:'device='+v});var w=new Worker('/w.js');w.onmessage=function gotReply(e){fetch('/reply?'+e.data)};w.postMessage(1)}
addEventListener('load',function onLoad(){setTimeout(later,300)})`,
  ],
  '/frame': ['text/html', `<script>function inFrame(){fetch('/fromframe?'+screen.width)}inFrame()</script>`],
  '/w.js': ['text/javascript', `onmessage=function work(e){postMessage(navigator.languages.length)}`],
};
test('the live view shows what a page takes, sends, stores and runs, and why', async () => {
  const site = http.createServer((q, r) => {
    let [type, body] = PAGES[q.url] ?? ['text/plain', 'ok'];
    if (q.url === '/') body += `<iframe src="http://localhost:${site.address().port}/frame"></iframe>`;
    r.setHeader('content-type', type);
    if (q.url === '/collect') r.setHeader('set-cookie', 'theirs=2');
    r.end(body);
  });
  await new Promise((ok) => site.listen(0, ok));
  site.unref();
  const home = `http://127.0.0.1:${site.address().port}`,
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
    store = new Store(dir),
    view = await live(`${home}/`, { headless: true, shields: false, every: 1500, store });
  try {
    const find = (f) => view.items.find(f);
    const { read, collect, reply, mine, theirs, framed } = await arrivals(
      {
        read: () => find((i) => /^Navigator\.?[hH]ardwareConcurrency$/.test(i.name)),
        collect: () => find((i) => i.url === `${home}/collect` && i.stack),
        reply: () => find((i) => i.url?.startsWith(`${home}/reply`) && i.stack),
        mine: () => find((i) => i.kind === 'store' && i.name === 'mine'),
        theirs: () => find((i) => i.kind === 'store' && i.name === 'theirs'),
        framed: () => find((i) => i.url?.includes('/fromframe?') && i.stack),
      },
      () => view.items.length,
    );
    const said = (i) => i.why.map((w) => w.what ?? `GAP ${w.gap}`);
    assert.equal(read.group, 'Browser and device');
    if (view.recorder) {
      assert.match(read.value, /^\d+$/);
      assert.deepEqual([read.who.url, read.who.line, read.page], [`${home}/a.js`, 1, collect.page]);
    } else assert.equal(read.who.fn, 'later');
    if (view.recorder)
      assert.deepEqual(said(read), [
        'a script read Navigator.hardwareConcurrency',
        'called from',
        'a timer went off',
        'set the timer, first for 300 ms',
        'the "load" event fired',
      ]);
    else
      assert.deepEqual(said(read), [
        'later ran',
        'a timer went off',
        'set a 300 ms timer',
        'onLoad ran',
        'the "load" event fired',
      ]);
    assert.ok(find((i) => i.kind === 'take' && i.group === 'Canvas'));
    assert.equal(collect.method, 'POST');
    assert.match(collect.body, /^device=\d+$/);
    assert.equal(collect.who.line, 2);
    assert.equal(collect.status, 200);
    // The chain crosses from the page into the worker and back.
    if (view.recorder)
      assert.deepEqual(said(reply), [
        'the "message" event fired',
        'a message arrived',
        'sent the message',
        'the "message" event fired',
        'a message arrived',
        'sent the message',
        'a timer went off',
        'set the timer, first for 300 ms',
        'the "load" event fired',
      ]);
    else
      assert.deepEqual(said(reply), [
        'gotReply ran',
        'a message arrived',
        'the worker sent a message',
        'work ran',
        'a message arrived',
        'the page sent a message',
        'later ran',
        'a timer went off',
        'set a 300 ms timer',
        'onLoad ran',
        'the "load" event fired',
      ]);
    assert.equal(mine.by, 'script');
    assert.equal(theirs.by, 'server');
    assert.equal(theirs.url, `${home}/collect`);
    assert.ok(find((i) => i.kind === 'run' && i.worker === `${home}/w.js`));
    const [p] = [...view.pages.values()].filter((x) => x.url === `${home}/`);
    if (view.recorder) {
      assert.equal(mine.page, p.id);
      assert.deepEqual([mine.who.url, mine.who.line], [`${home}/a.js`, 2]);
      assert.equal(view.items.filter((i) => i.kind === 'store' && i.name === 'mine').length, 1);
    }
    // Another site's iframe has its own process, yet belongs to the page it is on.
    assert.notEqual(framed.pid, collect.pid);
    assert.equal(framed.stack[0].fn, 'inFrame');
    for (const i of [read, collect, reply, framed]) assert.equal(i.page, p.id);
    const port = new URL(view.address).port,
      get = (path, host) =>
        new Promise((ok) =>
          http.get({ port, host: '127.0.0.1', path, headers: host ? { host } : {} }, (r) => {
            r.resume();
            ok(r.statusCode);
          }),
        );
    assert.equal(await get('/'), 404);
    assert.equal(await get(new URL(view.address).pathname, 'evil.example'), 404);
    assert.equal(await get(new URL(view.address).pathname), 200);
    // What was on the screen is what an agent reads back afterwards.
    await view.close();
    const { call } = harness(store, { mask: true }),
      o = await call('overview', { id: view.instance }),
      shop = o.pages.find((x) => x.url === `${home}/`);
    assert.ok(o.complete);
    assert.equal(o.events, view.items.length);
    assert.ok(/^Navigator\.?[hH]ardwareConcurrency/.test(shop.takes['Browser and device'][0]));
    assert.ok(shop.runs.some((r) => r.what?.startsWith('later ')));
    assert.ok(shop.sends.some((h) => h.host === new URL(home).host && h.sent > 0));
    assert.ok((view.recorder ? shop : o.unknown_page).stores.some((s) => s.startsWith('mine by a script'))); // without our recorder the page is unknown
    assert.equal(
      o.gaps.some((g) => g.what === 'blind time'),
      !view.recorder,
      'our recorder has no blind time',
    );
    const {
        events: [sent],
        total,
      } = await call('events', { id: view.instance, kind: 'send', text: '/collect' }),
      w = await call('why', { event: sent.event });
    assert.equal(total, 1);
    assert.match(sent.who, /^later http/);
    assert.match(w.what, /-> 200/);
    assert.match(w.body, /^<hidden/);
    assert.deepEqual(
      w.because.map((b) => b.what ?? b.unknown),
      said(collect),
    );
    assert.equal(
      (await call('note', { target: 'shop', text: 'sends the device', refs: [`event:${sent.event}`] })).refs[0],
      `event:${sent.event}`,
    );
    const [entry] = await call('instances');
    assert.equal(entry.kind, 'watched');
    assert.equal(entry.events, view.items.length);
    assert.ok(entry.requests > 3);
    // The code that names the address was the answer to a request, so that request holds it too.
    const { events: loaded } = await call('events', { id: view.instance, kind: 'send', text: '/a.js' });
    const code = loaded.find((e) => e.what.includes(`${home}/a.js`));
    const found = (await call('search', { text: '/collect', limit: 500 })).recordings.flatMap((r) => r.items);
    const requests = found.filter((h) => h.group === 'requests').map((h) => h.event);
    assert.deepEqual(requests, view.recorder ? [code.event, sent.event] : [sent.event]);
    assert.equal((await call('search', { text: 'Browser and device' })).total, 0, 'our own words are not search hits');
    await assert.rejects(call('diff', { a: String(view.instance) }), /watched session/);
    await assert.rejects(call('diff', { a: 'live' }), /No captures/);
    if (view.recorder) {
      const only = async (text) => (await call('events', { id: view.instance, kind: 'take', text })).events[0].event;
      const image = await only('toDataURL'),
        full = await call('value', { event: image, length: 50000 }),
        cut = await call('value', { event: image, offset: 5, length: 10 });
      assert.match(full.value, /^data:image\/png;base64,[\w+/]+=*$/);
      assert.deepEqual([full.value.length, full.more], [full.size, false]);
      assert.deepEqual([cut.value, cut.more], [full.value.slice(5, 15), true]);
      assert.equal(typeof (await call('value', { event: await only('hardwareConcurrency') })).value, 'number');
      await assert.rejects(call('value', { event: sent.event }), /no recorded value/);
      const cookie = (await call('events', { id: view.instance, kind: 'store', text: 'mine' })).events[0].event;
      assert.match((await call('value', { event: cookie })).value, /^<hidden/);
      assert.equal((await harness(store, { mask: false }).call('value', { event: cookie })).value, 'mine=1');
    }
    // The same session on the screen again.
    const again = await openSaved(store, view.instance);
    try {
      const reader = (await fetch(`${again.address}events`)).body.getReader();
      let text = '';
      while (!text.includes('\n\n')) text += Buffer.from((await reader.read()).value).toString('latin1');
      await reader.cancel();
      const start = JSON.parse(
        Buffer.from(text.slice(text.indexOf('data: ') + 6, text.indexOf('\n\n')), 'latin1').toString('utf8'),
      );
      assert.equal(start.saved.id, view.instance);
      assert.deepEqual(
        start.items.map(({ event, ...i }) => i),
        JSON.parse(JSON.stringify(view.items)),
      );
      assert.ok(start.items.some((i) => i.event === sent.event));
    } finally {
      again.close();
    }
    await assert.rejects(call('why', { event: 999999 }), /No event/);
  } finally {
    await view.close();
    site.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
