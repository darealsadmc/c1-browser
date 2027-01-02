// A page process that ended: what the recording says about it, and what the C1 page makes of that.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { crc32 } from '../interface/platform.js';
import { Session } from '../src/session.js';
import { serve, skip, start, until } from './c1-page.js';

const recording = fs.readFileSync(path.join(import.meta.dirname, 'data/full.c1rec'));
const [NUMBER, TEXT] = [1, 4];
const [URL_, VALUE, COUNT, RESULT, FRAME] = [5, 8, 18, 22, 31];

function field(id, value) {
  const text = typeof value === 'string';
  const out = Buffer.alloc(text ? 6 + value.length : 10);
  out.set([id, text ? TEXT : NUMBER]);
  if (text) {
    out.writeUInt32LE(value.length, 2);
    out.write(value, 6, 'latin1');
  } else out.writeBigUInt64LE(BigInt(value), 2);
  return out;
}
// Without a stream it is a record of the browser process.
function record(process, kind, time, fields, stream = 0) {
  const start = Buffer.alloc(32);
  start.writeUInt32LE(process, 0);
  start.writeUInt32LE(kind, 4);
  start.writeBigUInt64LE(BigInt(time), 16);
  start.writeUInt32LE(stream, 24);
  const body = Buffer.concat([start, ...fields.map((f) => field(...f))]);
  const head = Buffer.alloc(8);
  head.writeUInt32LE(body.length, 0);
  head.writeUInt32LE(crc32(body), 4);
  return Buffer.concat([head, body]);
}
const gone = (process, time) =>
  record(process, 65, time, [
    [RESULT, 3],
    [VALUE, 0x80000003],
  ]);
const page = (process, time) =>
  record(
    process,
    3,
    time,
    [
      [FRAME, 7],
      [URL_, 'https://example.test/'],
    ],
    9,
  );
const ringEnd = (process, time) =>
  record(process, 6, time, [
    [COUNT, 0],
    [RESULT, 1],
  ]);

test('a crash is an event that names the last thing the page did', () => {
  const session = new Session();
  const last = session.feed(new Uint8Array(recording)).findLast((i) => i.pid);
  const time = 1e15;
  session.feed(new Uint8Array(page(last.pid, time - 1)));
  const [crash] = session.feed(new Uint8Array(gone(last.pid, time))).filter((i) => i.kind === 'crash');
  assert.ok(crash, 'the event');
  assert.equal(crash.name, 'crashed');
  assert.equal(crash.code, '0x80000003');
  assert.match(crash.because, /own checks/);
  const deeds = session.items.filter((i) => i.pid === last.pid && i.kind !== 'crash' && i.kind !== 'run' && !i.world);
  const named = session.items[crash.last - 1];
  assert.equal(named.at, Math.max(...deeds.map((i) => i.at)), 'by time, also when another thread was read later');
  assert.notEqual(named.kind, 'run', 'that a script ran is written when it has ended, and is no deed');
  assert.equal(session.pages.get(crash.page).url, 'https://example.test/');
  assert.equal(crash.part, undefined, 'the whole page, not a frame of it');
  assert.equal(crash.over, undefined);
  session.feed(new Uint8Array(ringEnd(last.pid, time + 1)));
  assert.equal(
    session.items.filter((i) => i.kind === 'crash').length,
    1,
    'the end of its records is not a second crash',
  );
  session.feed(new Uint8Array(page(last.pid, time + 2)));
  assert.equal(crash.over, true, 'loaded again');
});

test('a process that never showed a page is left out', () => {
  const session = new Session();
  session.feed(new Uint8Array(recording));
  assert.equal(
    session.feed(new Uint8Array(gone(987654, 1e15))).some((i) => i.kind === 'crash'),
    false,
  );
});

const SITE = {
  '/': [
    'text/html',
    '<!doctype html><title>t</title><link rel=icon href="data:,"><script>navigator.maxTouchPoints</script>',
  ],
};
test('the C1 page says that a page crashed, until it is loaded again', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  const site = await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Trace');
  await until(
    'the page',
    () => c1("document.getElementById('view').innerText"),
    (s) => /maxTouchPoints/.test(s),
  );
  // The last thing before it. Opening the page read something too: the recording has every call, also those of a test.
  await site('navigator.maxTouchPoints');
  await site.send('Page.crash').catch(() => {});
  const banner = await until(
    'the banner',
    () => c1("document.getElementById('stopped').innerText"),
    (s) => /127\.0\.0\.1:\d+ \w+/.test(s),
  );
  assert.match(banner, /crashed|ended/);
  await c1("document.querySelector('#stopped button').click()");
  assert.match(
    await until(
      'its detail',
      () => c1("document.getElementById('detail').innerText"),
      (s) => /last events?/i.test(s),
    ),
    /maxTouchPoints/,
  );
  await site.send('Page.reload');
  await until(
    'the banner to go',
    () => c1("document.getElementById('stopped').hidden"),
    (x) => x === true,
  );
  assert.equal(
    await c1("document.getElementById('state').textContent.includes('gap')"),
    false,
    'the new process is not a gap in the old one',
  );
});
