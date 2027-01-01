// A list that many requests a second go into: it grows in small steps, glides at its end, and lets go of whoever
// leaves.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';
import { pageModule } from './page-files.js';

const { Reader } = await pageModule('reader.js');

test('the recording is looked at often while it grows, and seldom while nothing happens', async (t) => {
  const waits = [];
  const sizes = [10, 20, 30, 30, 30, 30, 30, 40];
  t.mock.method(globalThis, 'setTimeout', (act, ms) => {
    waits.push(ms);
    if (sizes.length) queueMicrotask(act);
  });
  const ask = async (what) =>
    what === 'state' ? { parts: [{ number: 1, size: sizes.shift() ?? 40 }] } : new ArrayBuffer(10);
  const reader = new Reader({ ask });
  reader.session.feed = () => [];
  reader.follow(() => {}, assert.fail, 400, 50);
  while (waits.length < 8) await new Promise((r) => setImmediate(r));
  assert.deepEqual(waits, [50, 50, 50, 100, 200, 400, 400, 50]);
});

const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/busy.js"></script>'],
  // A hundred requests a second, also on a computer whose timers come late
  '/busy.js': [
    'text/javascript',
    `let n = 0; const begin = performance.now();
setInterval(() => { while (n < (performance.now() - begin) / 10) { n++; fetch('/more').then((r) => r.text()); } }, 10);`,
  ],
  '/more': ['text/plain', 'ok'],
};
// In the page: where the list is at each frame for a while, and how many rows came at once.
const WATCH = `(async () => {
  const view = document.getElementById('view');
  const rows = () => Math.round(parseFloat(document.querySelector('[data-grid]').style.height) / 24);
  const tops = [], added = []; let was = rows();
  for (const end = performance.now() + 4000; performance.now() < end; ) {
    await new Promise(requestAnimationFrame);
    tops.push(view.scrollTop);
    if (rows() !== was) { added.push(rows() - was); was = rows(); }
  }
  return { tops, added, left: view.scrollHeight - view.clientHeight - view.scrollTop };
})()`;
const middle = (list) => list.toSorted((a, b) => a - b)[list.length >> 1];

test('a list with a hundred new requests a second grows in small steps', { skip, timeout: 90000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Network');
  await until(
    'requests',
    () => c1("document.getElementById('view').scrollHeight"),
    (n) => n > 3000,
  );
  const atTop = await c1(WATCH);
  t.diagnostic(`rows at once: ${middle(atTop.added)}, ${atTop.added.length} times in 4 s`);
  assert.ok(middle(atTop.added) <= 25, 'not half a second of them at once');
  assert.ok(atTop.tops.every((top) => top === 0));

  await c1("document.getElementById('view').scrollTop = 1e9");
  const atEnd = await c1(WATCH);
  const steps = atEnd.tops.slice(1).map((top, n) => top - atEnd.tops[n]);
  const moved = steps.filter((by) => by > 0);
  t.diagnostic(`moved in ${moved.length} of ${steps.length} frames, ${middle(moved)} pixels`);
  assert.ok(Math.min(...steps) >= 0, 'never back');
  assert.ok(moved.length > 60, 'glides instead of jumping');
  assert.ok(atEnd.left < 800, 'stays at the end');

  // Somebody who goes up is left alone, also in the middle of the glide, and so is another view.
  await c1("document.getElementById('view').scrollTop -= 400");
  const gone = await c1(WATCH);
  assert.equal(new Set(gone.tops.slice(5)).size, 1);
  await c1("document.getElementById('view').scrollTop = 1e9");
  await c1(
    "new Promise((r) => setTimeout(r, 500)).then(() => [...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'Overview').click())",
  );
  const other = await c1(
    'new Promise((r) => setTimeout(r, 500)).then(() => document.getElementById("view").scrollTop)',
  );
  assert.equal(other, 0);
});
