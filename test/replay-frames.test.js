// The way protection code is built: frames in frames, workers made from text, frames that are gone while their code
// still runs. All of it has to live on while answers are recorded and handed back. Local pages only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { tell } from '../src/replay.js';
import { Store } from '../src/store.js';

// The first thing a realm asks for is also when a replay waits for its tape. Math.random is the hardest place for that:
// V8 may not collect garbage there.
const FIRST = {
  random: 'Math.random()',
  clock: 'performance.now()',
  date: 'Date.now()',
  bytes: '[...crypto.getRandomValues(new Uint8Array(4))]',
};
const script = (code) => `<script>${code}<${'/'}script>`;
const WASM =
  '[0,97,115,109,1,0,0,0,1,7,1,96,2,127,127,1,127,3,2,1,0,7,7,1,3,97,100,100,0,0,10,9,1,7,0,32,0,32,1,106,11]';

const PAGE = `<!doctype html><title>frames</title><body>${script(`
const results = {};
const waiting = new Set();
const expect = name => waiting.add(name);
addEventListener('message', e => {
  if (!waiting.delete(e.data?.name)) return;
  results[e.data.name] = e.data.got;
  if (!waiting.size) fetch('/result', { method: 'POST', body: JSON.stringify(results) });
});
function frame(name, attributes) {
  expect(name);
  document.body.append(Object.assign(document.createElement('iframe'), attributes));
}
function worker(name, code) {
  expect(name);
  const w = new Worker(URL.createObjectURL(new Blob([code])));
  w.onmessage = e => dispatchEvent(new MessageEvent('message', { data: e.data }));
}
const FIRST = ${JSON.stringify(FIRST)};
for (const [name, code] of Object.entries(FIRST)) {
  const say = '{ name: "NAME", got: [' + code + ', Math.random(), Date.now(), crypto.randomUUID()] }';
  frame('srcdoc ' + name, { srcdoc: '<script>parent.postMessage(' + say.replace('NAME', 'srcdoc ' + name) + ', "*")<\\/script>' });
  worker('worker ' + name, 'postMessage(' + say.replace('NAME', 'worker ' + name) + ')');
}
frame('sandboxed', { src: '/inner?sandboxed', sandbox: 'allow-scripts' });
frame('other site', { src: location.href.replace('127.0.0.1', 'localhost') + 'inner?other%20site' });
// WASM is compiled while no script runs, and the answer is used in a microtask.
worker('wasm', 'WebAssembly.compile(new Uint8Array(${WASM})).then(() => performance.now()).then(now => postMessage({ name: "wasm", got: [now, Math.random()] }))');
// Functions of a frame that is gone.
expect('gone');
{
  const f = document.body.appendChild(document.createElement('iframe'));
  const w = f.contentWindow, now = w.performance.now.bind(w.performance), random = w.Math.random, D = w.Date;
  f.remove();
  const got = [];
  for (const ask of [now, random, () => D.now()]) try { got.push(typeof ask()); } catch (e) { got.push(e.name); }
  setTimeout(() => postMessage({ name: 'gone', got }, '*'), 50);
}
// Browser functions with no code of the page around them.
setTimeout(performance.now.bind(performance));
Promise.resolve().then(Math.random).then(performance.now.bind(performance));
[1, 2, 3].map(Math.random);
// A worker that is ended in the middle of asking, before its code ever comes to an end.
expect('endless');
{
  const code = 'postMessage(1); for (;;) { performance.now(); Math.random(); crypto.getRandomValues(new Uint8Array(9)) }';
  const w = new Worker(URL.createObjectURL(new Blob([code])));
  w.onmessage = () => setTimeout(() => { w.terminate(); postMessage({ name: 'endless', got: [] }, '*'); }, 100);
}
// Code that V8 has optimised.
expect('hot');
{
  let n = 0;
  const f = () => { n += Date.now() % 2 + Math.random() + performance.now() % 1; };
  for (let i = 0; i < 30000; i++) f();
  postMessage({ name: 'hot', got: [n] }, '*');
}
`)}`;
const INNER = script(`
const name = decodeURIComponent(location.search.slice(1));
top.postMessage({ name, got: [Math.random(), performance.now(), Date.now(), navigator.userAgent] }, '*');
`);

test('frames and workers live on and are told the same', { timeout: 120000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const server = http.createServer((q, r) => {
    const page = { '/': PAGE, '/inner': INNER }[q.url.split('?')[0]];
    r.setHeader('content-type', page ? 'text/html' : 'text/plain');
    r.end(page ?? 'ok');
  });
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r);
  });
  t.after(() => server.close());
  const options = { headless: true, idle: 1000, timeout: 30000 };
  const visit = async (replay) => {
    const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, { ...options, replay });
    const [r] = store.all("SELECT req_body FROM requests WHERE instance=? AND method='POST'", id);
    const gaps = store.all('SELECT what, detail FROM gaps WHERE instance=?', id);
    assert.ok(r, `every frame and worker answered: ${JSON.stringify(gaps)}`);
    return { id, given: JSON.parse(store.get(r.req_body)), config: JSON.parse(store.instance(id).config) };
  };
  const first = await visit();
  if (!first.config.exact && !process.env.C1_BROWSER) {
    t.skip('this browser does not keep answers');
    return;
  }
  const again = await visit(store.instance(first.id));
  t.diagnostic(tell(again.config.replay).join('\n'));
  assert.deepEqual(again.given, first.given);
});
