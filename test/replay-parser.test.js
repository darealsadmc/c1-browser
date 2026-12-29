// Where the parser stops and when answers arrive have their place in the recorded order. Each case is a fault that was
// found by reading before the engine was built. Local pages only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { ANSWER } from '../src/answers.js';
import { capture } from '../src/capture.js';
import { knowsParser } from '../src/order.js';
import { tell } from '../src/replay.js';
import { Store } from '../src/store.js';
import { makeTapes, readTapes } from '../src/tape.js';

const PIXEL = Buffer.from('R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', 'base64');
const SEND = `const out = {}; const send = (to = '') => fetch(to + '/result', { method: 'POST', mode: 'no-cors', body: JSON.stringify(out) });`;
const page = (code, body = '') =>
  `<!doctype html><title>parser</title><body><script>${SEND}
${code}</script>${body}`;

// `answers`: path -> (request, response) => ... Gives a function that visits the page, or replays such a visit.
async function site(t, body, answers = {}) {
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/plain');
    const answer = answers[q.url.replace(/[\d?].*$/, '')];
    if (answer) answer(q, r);
    else r.end(q.url === '/' ? body : 'ok');
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const store = new Store(dir);
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return async (replay) => {
    const began = Date.now();
    const options = { headless: true, idle: 1500, timeout: 25000, replay };
    const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, options);
    const took = Date.now() - began;
    const [r] = store.all("SELECT req_body FROM requests WHERE instance=? AND method='POST'", id);
    assert.ok(r, 'the page sent its result');
    const config = JSON.parse(store.instance(id).config);
    const threads = config.order ? JSON.parse(store.get(config.order)) : [];
    const turns = threads.flatMap((thread) => thread.turns.map(([what]) => what));
    return { id, took, store, config, threads, turns, given: JSON.parse(store.get(r.req_body)) };
  };
}
const old = (t, { threads }) => {
  if (knowsParser(threads)) return false;
  t.skip('this browser does not write down where the parser stops');
  return true;
};
const stopsOf = (turns) =>
  turns.filter((what) => what.startsWith('parser stops ')).map((what) => parseInt(what.slice(13), 10));
const isWhole = ({ config }) =>
  assert.ok(
    config.replay.order.every((o) => !o.expected && !o.got),
    tell(config.replay).join('\n'),
  );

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

test('after 5,000 requests without an end, an answer still has its place', { timeout: 120000 }, async (t) => {
  // Another port, because the first six requests keep every connection to the first one.
  const other = http.createServer((q, r) => r.setHeader('access-control-allow-origin', '*').end('ok'));
  await new Promise((ok) => {
    other.listen(0, '127.0.0.1', ok);
  });
  t.after(() => other.close());
  const to = `http://127.0.0.1:${other.address().port}`;
  const code = `let ended = 0;
    for (let i = 0; i < 5100; i++) fetch('/never?' + i).then(() => ended++, () => ended++);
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
  const goesOn = first.turns.filter((what) => what.startsWith('parser goes on')).length;
  assert.ok(stopsOf(first.turns).length > goesOn && goesOn > 0, 'the case is there: more stops than turns to go on');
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

// The recording has timers that the changed replay never sets. What comes after them may not wait for ever.
test('what never comes is passed over, and the order goes on behind it', { timeout: 120000 }, async (t) => {
  const code = `out.order = []; const has = navigator.hardwareConcurrency !== 77;
    ${Array.from({ length: 12 }, (_, i) => {
      const line = `setTimeout(() => out.order.push(${i}), ${20 + i * 10});`;
      return i % 5 === 2 ? `if (has) ${line}` : line;
    }).join('\n    ')}
    setTimeout(send, 400);`;
  const visit = await site(t, page(code));
  const first = await visit();
  if (old(t, first)) return;
  const { store, config } = first;
  let changed = 0;
  const tape = makeTapes(readTapes(store.get(config.tape)), (run) => {
    if (run.api !== 'Navigator.get hardwareConcurrency') return run;
    changed++;
    return { ...run, kind: ANSWER.number, number: 77, text: undefined };
  });
  assert.ok(changed, 'the page asked');
  store.update('instances', first.id, { config: JSON.stringify({ ...config, tape: store.put(tape) }) });
  const again = await visit(store.instance(first.id));
  assert.deepEqual(
    again.given.order,
    first.given.order.filter((n) => n % 5 !== 2),
  );
});
