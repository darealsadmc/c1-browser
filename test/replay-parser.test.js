// Where the parser stops and when answers arrive have their place in the recorded order. Each case is a fault that was
// found by reading before the engine was built. Local pages only.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { tell } from '../src/replay.js';
import { isWhole, old, page, site } from './replay-site.js';

const PIXEL = Buffer.from('R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', 'base64');
const stopsOf = (turns) =>
  turns.filter((what) => what.startsWith('parser stops ')).map((what) => parseInt(what.slice(13), 10));

// With a second of waiting for each image, this took 12 seconds longer or gave the order up.
test('images that nobody listens to hold nobody up', { timeout: 120000 }, async (t) => {
  const images = Array.from({ length: 12 }, (_, i) => `<img src="/image${i}">`).join('');
  const code = `out.order = []; setTimeout(() => out.order.push('timer'), 50);
    onload = () => { out.order.push('load'); send(); };`;
  const visit = await site(t, page(code, images), {
    '/image': async (q, r) => {
      await sleep(200);
      r.setHeader('content-type', 'image/gif');
      r.end(PIXEL);
    },
  });
  const first = await visit();
  if (old(t, first)) return;
  const again = await visit(first.store.instance(first.id));
  assert.deepEqual(again.given, first.given);
  isWhole(again);
  assert.ok(again.took - first.took < 4000, `${first.took} ms, and ${again.took} ms in the replay`);
});

test('after 1,300 requests without an end, an answer still has its place', { timeout: 120000 }, async (t) => {
  // The browser lets every further request of a page fail when 1,350 are open.
  // Another port, because the first six requests keep every connection to the first one.
  const other = http.createServer((q, r) => r.setHeader('access-control-allow-origin', '*').end('ok'));
  await new Promise((ok) => {
    other.listen(0, '127.0.0.1', ok);
  });
  t.after(() => other.close());
  const to = `http://127.0.0.1:${other.address().port}`;
  const code = `let ended = 0;
    for (let i = 0; i < 1300; i++) fetch('/never?' + i).then(() => ended++, () => ended++);
    setTimeout(async () => { await fetch('${to}/after'); out.ended = ended; send('${to}'); }, 1000);`;
  const visit = await site(t, page(code), { '/never': () => {} });
  const first = await visit();
  if (old(t, first)) return;
  assert.equal(first.given.ended, 0, 'the requests are open');
  assert.ok(first.turns.includes(`network ${to}/after`));
});

test('a parser that a script lets go on keeps its place', { timeout: 180000 }, async (t) => {
  const scripts = Array.from({ length: 6 }, (_, i) => `<script src="/part${i}.js"></script><p>${i}</p>`).join('');
  const code = `out.order = []; let n = 0;
    const every = setInterval(() => { out.order.push('timer'); if (++n === 12) clearInterval(every); }, 15);
    onload = () => { out.order.push('load'); setTimeout(send, 400); };`;
  const end = `<script>out.order.push('end')</script>`;
  const visit = await site(t, page(code, `${scripts}${'<b>x</b>'.repeat(20000)}${end}`), {
    '/part': async (q, r) => {
      await sleep(30);
      r.setHeader('content-type', 'text/javascript');
      r.end(`out.order.push('${q.url}'); document.write('<i>written</i>');`);
    },
  });
  const first = await visit();
  if (old(t, first)) return;
  // Whether a script went on with the parser itself, without a turn, is a matter of time and cannot be made to happen.
  const goesOn = first.turns.filter((what) => what.startsWith('parser goes on')).length;
  assert.ok(goesOn > 0);
  t.diagnostic(`${stopsOf(first.turns).length} stops and ${goesOn} turns to go on: the case needs more stops`);
  for (let i = 0; i < 3; i++) {
    const again = await visit(first.store.instance(first.id));
    assert.deepEqual(again.given.order, first.given.order, tell(again.config.replay).join('\n'));
    isWhole(again);
  }
});

test('a document that a script parses is not the parser of the page', { timeout: 120000 }, async (t) => {
  const code = `const text = '<p>x</p>'.repeat(5000);
    out.parsed = new DOMParser().parseFromString(text, 'text/html').querySelectorAll('p').length;
    const made = document.implementation.createHTMLDocument('');
    made.write(text); made.close();
    out.written = made.querySelectorAll('p').length;
    onload = () => send();`;
  const visit = await site(t, page(code, '<p>own</p>'));
  const first = await visit();
  if (old(t, first)) return;
  assert.deepEqual(first.given, { parsed: 5000, written: 5000 });
  const most = Math.max(...stopsOf(first.turns));
  assert.ok(most < 30, `a stop behind ${most} tags, and the page has fewer than 30`);
});
