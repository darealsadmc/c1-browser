// "live": questions to the browser that is open now. Here its profile is made up; live-browser.test.js uses a real one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { OpenBrowser } from './open-browser.js';
import { AGENT, shop, Site } from './shop.js';
import { inParts, Recording } from './write-recording.js';

// An hour, or less when this computer was started only now: no browser is older than that.
const LONG = Math.min(3_600_000, os.uptime() * 500);
const open = (t, options) => {
  const all = desk(t);
  return { ...all, browser: new OpenBrowser(path.join(all.dir, 'data/profile'), options) };
};
const between = { recording: 'live', question: 'between', from_ms: 0, to_ms: 9e12 };

test('without a browser it says so, also when a crash left parts behind', async (t) => {
  const { call } = desk(t);
  await assert.rejects(call('find', { recording: 'live', text: 'x' }), /No C1 browser is running/);
  const { call: again, browser } = open(t);
  browser.write(shop());
  assert.ok((await again('find', { recording: 'live', text: AGENT })).readings.total);
  browser.crash();
  await assert.rejects(again('find', { recording: 'live', text: AGENT }), /No C1 browser is running/);
});

test('parts of an earlier browser are not taken for this one', async (t) => {
  const { call, dir, browser } = open(t, { started: new Date(Date.now() - LONG) });
  browser.write(shop());
  browser.crash();
  const silent = new OpenBrowser(path.join(dir, 'data/profile'), { records: false });
  await assert.rejects(call('find', { recording: 'live', text: AGENT }), /running, but it does not record/);
  assert.ok(fs.existsSync(browser.part()), 'nothing was removed');
  silent.nextPart();
  const empty = await call('ask', { ...between });
  assert.equal(empty.events.total, 0);
});

test('a lock file from before the computer started is not a browser', async (t) => {
  const { call, browser } = open(t);
  fs.utimesSync(browser.lock, new Date(0), new Date(0));
  await assert.rejects(call('find', { recording: 'live', text: 'x' }), /No C1 browser is running/);
});

// Two seconds of a page, beginning now.
function longVisit() {
  const site = new Site(undefined, { started: Date.now() });
  const at = site.script('https://cdn.example/a.js', 'x');
  for (let n = 0; n < 40; n++) {
    site.read(at(1), 'Page', `get value${n}`, `value number ${n}`);
    site.request(at(1), `https://shop.example/in?n=value%20number%20${n}`);
    site.wait(40);
  }
  return site.end();
}
// Where the records end that the browser has written `ms` after it began.
function writtenAfter(bytes, ms, at) {
  while (at < bytes.length && Number(bytes.readBigUInt64LE(at + 24)) / 1e6 <= ms) at += 8 + bytes.readUInt32LE(at);
  return at;
}
const told = (answer) => answer.events.items.map((e) => [e.event, e.what, e.who]);

test('an event has the same number however often and in whatever pieces it is read', async (t) => {
  // The browser played here can not write while it is asked. With the real clock a slow answer would look like a page
  // that has fallen silent.
  const clock = t.mock.timers;
  clock.enable({ apis: ['Date'], now: Date.now() });
  const { call, dir, browser, file } = open(t, { started: new Date(Date.now() - 100) });
  const bytes = longVisit();
  const begun = Date.now();
  const ask = { ...between, limit: 500 };
  const seen = [];
  for (let [from, at] = [0, 8]; from < bytes.length; from = at) {
    at = writtenAfter(bytes, Date.now() - begun, at);
    browser.write(bytes.subarray(from, at));
    clock.tick(37);
    // An answer may come later, so only what was asked is compared.
    const now = told(await call('ask', ask)).map(([event, what]) => [event, what.split(' -> ')[0]]);
    assert.deepEqual(now.slice(0, seen.length), seen, 'what was told before stays as it was');
    seen.splice(0, seen.length, ...now);
  }
  assert.ok(seen.length > 40 && seen.length < 80, 'the last moment waits for the rest of its piece');
  clock.tick(1200);
  const all = told(await call('ask', ask));
  assert.equal(all.length, 80);
  assert.deepEqual(told(await call('ask', { ...ask, recording: file('whole.c1rec', bytes) })), all);
  const second = new Store(path.join(dir, 'data'));
  const theirs = told(await harness(second).call('ask', ask));
  second.close();
  assert.deepEqual(theirs, all, 'another program that begins to read now');
  assert.deepEqual((await call('ask', ask)).gaps, []);
  assert.equal((await call('follow', { recording: 'live' })).pages[0].went_to.items[0].readings.length, 40);
});

// As the browser writes a part: it says first which one it is.
function numbered(bytes, count) {
  const begin = new Recording().add('PartBegin', { value: Date.now(), count }, { process: 0, stream: 0, at: 0 });
  return Buffer.concat([begin.bytes, bytes.subarray(8)]);
}
test('it goes on across parts, and says when one was removed before it was read', async (t) => {
  const { call, browser } = open(t);
  const [first, second, third] = inParts(shop(), 3);
  browser.write(first);
  const before = (await call('ask', between)).events.total;
  fs.rmSync(browser.part());
  browser.nextPart();
  browser.write(second);
  browser.nextPart();
  browser.write(third);
  const all = await call('ask', between);
  assert.ok(all.events.total > before);
  assert.deepEqual(all.gaps, [], 'a part that was read may go');

  const { call: late, browser: old } = open(t);
  old.write(first);
  old.nextPart();
  old.write(numbered(second, 2));
  fs.rmSync(old.part(1));
  const cut = await late('ask', between);
  const told = cut.gaps.filter((g) => /beginning is missing/.test(g.detail));
  assert.deepEqual(told.map((g) => g.detail), ['1 part of the session is missing before part 2, so the beginning is missing']); // prettier-ignore
  assert.equal(cut.gaps.length > 1, true, 'and the records that are missing');
});

test('another browser starts another recording', async (t) => {
  const { call, dir, browser } = open(t, { started: new Date(Date.now() - LONG) });
  browser.write(shop());
  const { total } = (await call('ask', between)).events;
  browser.crash();
  const next = new OpenBrowser(path.join(dir, 'data/profile'));
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'x');
  site.read(at(1), 'Screen', 'get width', 1920);
  next.write(site.end());
  const now = (await call('ask', between)).events;
  assert.equal(now.total, 1);
  assert.ok(total > 1);
});

test('a request that has not ended says so', async (t) => {
  const { call, browser } = open(t);
  const bytes = shop();
  // Up to the answer to the first request: the browser has asked and waits.
  let at = 8;
  for (let records = 0; records < 5; records++) at += 8 + bytes.readUInt32LE(at);
  browser.write(bytes.subarray(0, at));
  const [{ event, what }] = (await call('ask', between)).events.items;
  assert.match(what, /^GET .* no answer yet/);
  assert.match((await call('follow', { recording: 'live', event })).missing, /not ended yet/);
});
