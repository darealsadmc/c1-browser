// The open browser at a glance, and what is new in it.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { OpenBrowser } from './open-browser.js';
import { shop, Site } from './shop.js';

const open = (t, options, browser) => {
  const all = desk(t, options);
  return { ...all, browser: new OpenBrowser(path.join(all.dir, 'data/profile'), browser) };
};

test('browser says whether one is open, whether it records, and what its pages did', async (t) => {
  const { call } = desk(t);
  assert.equal((await call('browser', {})).running, false);
  const silent = open(t, {}, { records: false });
  const mute = await silent.call('browser', {});
  assert.deepEqual([mute.running, mute.recording], [true, false]);

  const { call: ask, browser } = open(t);
  const site = (s, at) => s.request(at(1), 'https://shop.example/gone', { status: 404 });
  browser.write(shop({ extra: site }));
  const now = await ask('browser', {});
  assert.deepEqual([now.running, now.recording, now.pages.total], [true, 'live', 1]);
  const [page] = now.pages.items;
  assert.deepEqual([page.page, page.url, page.requests, page.failed_requests], [1, 'https://shop.example/start', 4, 1]);
  assert.deepEqual([page.answers_4xx, page.answers_5xx, page.net_errors], [1, undefined, undefined]);
  assert.equal(page.ended, undefined);
  browser.crash();
  assert.equal((await ask('browser', {})).running, false);
});

test('pages that were left are counted, and one whose process is gone has ended', async (t) => {
  const { call, browser } = open(t);
  const site = new Site('https://shop.example/a');
  site.wait(1000);
  site.add('RealmBegin', { url: 'https://shop.example/b', frame: 'FRAME1', top: 'FRAME1' });
  site.add('RingEnd', { count: 0, result: 1 }, { stream: 0, realm: 0 });
  browser.write(site.end());
  const [page] = (await call('browser', {})).pages.items;
  assert.deepEqual([page.url, page.visits, page.ended], ['https://shop.example/b', 2, true]);
});

test('news tells only what came since the last question', async (t) => {
  const { call, browser } = open(t);
  const bytes = shop();
  // Up to the end of the first request.
  let at = 8;
  for (let n = 0; n < 8; n++) at += 8 + bytes.readUInt32LE(at);
  browser.write(bytes.subarray(0, at));
  const first = await call('news', {});
  assert.match(first.note, /first question/);
  assert.equal(first.total, 1);
  assert.equal(first.pages.items[0].url, 'https://shop.example/start');
  assert.equal((await call('news', {})).total, 0);

  browser.write(bytes.subarray(at));
  const next = await call('news', {});
  assert.equal(next.total, 10);
  assert.equal(next.pages, undefined);
  assert.equal(next.code.items[0].url, 'https://cdn.example/collect.js?nothing%20special');
  assert.deepEqual(next.requests.items.map((r) => r.host).toSorted(), ['collect.example', 'shop.example']);
  assert.equal(next.messages.total, 2);
  assert.equal(next.wasm_calls.total, 1);
  const names = next.readings.items.flatMap((r) => r.readings).toSorted();
  assert.deepEqual(names, ['HTMLCanvasElement.toDataURL', 'JSON.stringify', 'Navigator.userAgent', 'Screen.width']);
  const again = await call('news', { since: first.until });
  assert.equal(again.total, next.total, 'an event number does the same');
  const everything = await call('news', { since: 0, limit: 1 });
  assert.equal(everything.total, 11);
  assert.equal(everything.messages.left_out, 1);
});

test('a request that was still running last time is told when it has ended', async (t) => {
  const { call, browser } = open(t);
  const bytes = shop();
  let at = 8;
  for (let n = 0; n < 5; n++) at += 8 + bytes.readUInt32LE(at);
  browser.write(bytes.subarray(0, at));
  const first = await call('news', {});
  assert.equal(first.requests.total, 1);
  browser.write(bytes.subarray(at));
  const next = await call('news', {});
  assert.deepEqual(
    next.ended_later.items.map((e) => [e.event, e.what]),
    [[first.until, 'GET https://shop.example/start -> 200, sent 0 bytes']],
  );
});

test('a page that stands still shows where, with the process it takes to let it go on', async (t) => {
  const { call, browser } = open(t);
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'function look(){ return navigator.userAgent }');
  const locals = Buffer.from(JSON.stringify([{ fn: 'look', vars: [['local', 'secret', '"word"']] }]));
  site.add('Pause', { type: 1, task: 1, api: 'Navigator', name: 'get userAgent', locals, stack: at(1) });
  const stopped = site.written;
  browser.write(stopped);
  const live = { recording: 'live' };
  const [here] = (await call('browser', {})).stops.items;
  assert.equal(here.process, 7);
  assert.match(here.what, /^stands still at Navigator\.userAgent/);
  assert.match(here.who, /^look /);
  assert.equal((await call('news', {})).stops.items[0].process, 7);
  const [listed] = (await call('events', { ...live, kind: 'pause' })).events;
  assert.equal(listed.event, here.event);
  assert.match(listed.what, /process 7/);
  const why = await call('why', { ...live, event: here.event });
  assert.deepEqual([why.process, why.variables.functions[0].fn], [7, 'look']);

  site.add('Pause', { type: 2, task: 1 });
  browser.write(site.end().subarray(stopped.length));
  assert.equal((await call('browser', {})).stops, undefined);
  assert.match((await call('why', { ...live, event: here.event })).what, /^stood still/);
});

test('news works on a saved recording too', async (t) => {
  const { call, file, save } = desk(t);
  save(file('other.c1rec', shop()));
  const id = String(save(file('shop.c1rec', shop())));
  const all = await call('news', { recording: id });
  const { events } = await call('events', { id: Number(id) });
  assert.equal(all.total, events.length);
  const middle = events[4].event;
  assert.equal((await call('news', { recording: id, since: middle })).instance, Number(id));
});

test('words of the page stay inside their marks', async (t) => {
  const { call, browser } = open(t, { typed: true });
  browser.write(
    shop({
      words: CANARY,
      extra: (site, at) => {
        site.request(at(1), `https://x.example/${encodeURIComponent(CANARY)}?${CANARY}`, { status: 500 });
        site.cookie(at(1), `${CANARY}=1`);
        site.wasm(at(1), CANARY, []);
        const locals = Buffer.from(JSON.stringify([{ fn: CANARY, vars: [['local', CANARY, CANARY]] }]));
        site.add('Pause', { type: 1, task: 1, api: 'Navigator', name: 'get userAgent', locals, stack: at(1) });
        site.add('RealmBegin', { url: `https://x.example/${CANARY}`, frame: 'F2', top: 'F2' });
      },
    }),
  );
  const [now, news] = [await call('browser', {}), await call('news', {})];
  const stop = await call('why', { recording: 'live', event: now.stops.items[0].event });
  assert.equal(now.stops.items[0].process, 7);
  assert.equal(now.stops.items[0].did, 'stands still');
  for (const answer of [now, news, stop, await call('news', { since: 1, page: 1 })]) {
    assert.ok(JSON.stringify(answer).includes(CANARY));
    assert.deepEqual(
      outside(answer).filter((s) => s.includes(CANARY)),
      [],
    );
    assert.deepEqual(unknownFields(answer), []);
  }
});
