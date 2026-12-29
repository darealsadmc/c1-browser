// How many processors and how much memory each kind of context is told in one visit. Only pages of this computer.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { visit } from '../src/visit.js';

const TOLD = "const told = () => navigator.hardwareConcurrency + ' and ' + navigator.deviceMemory;";
const FILES = {
  '/worker.js': `${TOLD} postMessage(told());`,
  '/nested.js': "const w = new Worker('/worker.js'); w.onmessage = (e) => postMessage(e.data);",
  '/shared.js': `${TOLD} onconnect = (e) => e.ports[0].postMessage(told());`,
  '/service.js': `${TOLD} onmessage = (e) => e.source.postMessage(told());`,
  // Every answer goes to the top, with the name of its context.
  '/ask.js': `${TOLD}
const { where } = document.currentScript.dataset;
const say = (kind) => (value) => top.postMessage(where + kind + ' = ' + (value.data ?? value), '*');
const code = ${JSON.stringify(`${TOLD} postMessage(told());`)};
const start = (kind, address, options) => {
  new Worker(address, options).onmessage = say(kind);
};
say('')(told());
start(', worker', '/worker.js');
start(', module worker', '/worker.js', { type: 'module' });
start(', nested worker', '/nested.js');
start(', blob: worker', URL.createObjectURL(new Blob([code])));
start(', data: worker', 'data:text/javascript,' + encodeURIComponent(code));
new SharedWorker('/shared.js').port.onmessage = say(', shared worker');
navigator.serviceWorker.onmessage = say(', service worker');
navigator.serviceWorker.register('/service.js').then((r) => (r.installing ?? r.waiting ?? r.active).postMessage(0));`,
};
const HEAD = '<!doctype html><title>contexts</title><link rel="icon" href="data:,">';
const ask = (where) => `<script src="/ask.js" data-where="${where}"></script>`;
const top = (other) => `${HEAD}<pre id="all"></pre>
<script>onmessage = (e) => { all.textContent += e.data + '\n'; };</script>
${ask('page')}<iframe src="/same"></iframe><iframe src="${other}/other"></iframe>`;

const KINDS = ['', ', worker', ', module worker', ', nested worker', ', blob: worker', ', data: worker'];
const LASTING = [', shared worker', ', service worker'];
const named = (where, kinds) => kinds.map((kind) => where + kind);

test('a page, its frames and their workers are told the same numbers', { todo: 'not seen passing yet' }, async (t) => {
  const server = http.createServer(({ url }, response) => {
    const pages = {
      '/': top(`http://localhost:${server.address().port}`),
      '/same': HEAD + ask('frame'),
      '/other': HEAD + ask('frame of another site'),
    };
    const type = FILES[url] ? 'text/javascript' : 'text/html';
    response.writeHead(FILES[url] || pages[url] ? 200 : 404, { 'content-type': type });
    response.end(FILES[url] ?? pages[url]);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = `http://127.0.0.1:${server.address().port}/`;
  const { text = [] } = await visit(address, { program: process.env.C1_BROWSER, headless: true, seconds: 5 });
  const told = new Map(text.map((line) => line.split(' = ')));
  const same = [
    ...named('page', [...KINDS, ...LASTING]),
    ...named('frame', [...KINDS, ...LASTING]),
    ...named('frame of another site', KINDS),
  ];
  const others = named('frame of another site', LASTING);
  assert.deepEqual([...told.keys()].sort(), [...same, ...others].sort(), 'every context answered');
  for (const name of same) assert.equal(told.get(name), told.get('page'), name);
  // Brave uses the site of the worker for these two. Two sites can have the same numbers by accident.
  assert.equal(told.get(others[0]), told.get(others[1]));
});
