// Answers that no server sent: the browser asks for a page again because it needs client hints, its cache answers after
// the server confirmed the entry, a service worker makes an answer up. A replay has to give the page what it got.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { capture, captureQuiet } from '../src/capture.js';
import { Store } from '../src/store.js';
import { skip } from './c1-page.js';

const page = (code) => `<!doctype html><title>t</title><link rel=icon href="data:,"><script>
const out = {};
async function tell(name, asked) {
  const r = await asked;
  out[name] = [r.status, r.redirected, r.headers.get('content-type'), await r.text()];
}
(async () => {
  ${code}
  fetch('/result', { method: 'POST', body: JSON.stringify(out) });
})();</script>`;
const PAGES = {
  '/critical': page("out.ran = 'yes';"),
  '/answers': page(`await tell('first', fetch('/tagged'));
  await tell('confirmed', fetch('/tagged', { cache: 'no-cache' }));
  await tell('asked', fetch('/tagged', { headers: { 'If-None-Match': '"1"' } }));
  await tell('moved', fetch('/moved'));
  await tell('nowhere', fetch('/nowhere'));`),
  '/worker': page(`const { serviceWorker } = navigator;
  const isTaken = new Promise((r) => { serviceWorker.oncontrollerchange = r; });
  await serviceWorker.register('/worker.js');
  await isTaken;
  await tell('made', fetch('/made'));
  await tell('passed', fetch('/passed'));`),
  '/worker-with-a-cache': page(`await navigator.serviceWorker.register('/caching.js');
  await navigator.serviceWorker.ready;
  await new Promise((r) => setTimeout(r, 300));
  const { active } = await navigator.serviceWorker.ready;
  const { port1, port2 } = new MessageChannel();
  const answer = new Promise((r) => { port1.onmessage = ({ data }) => r(data); });
  active.postMessage('what is kept', [port2]);
  out.kept = await answer;`),
  '/worker-of-modules': page(`const { serviceWorker } = navigator;
  const heard = new Promise((r) => { serviceWorker.onmessage = ({ data }) => r(data); });
  await serviceWorker.register('/module.js', { type: 'module' });
  serviceWorker.startMessages();
  out.heard = await heard;`),
  '/shared': page(`const { port } = new SharedWorker('/shared.js');
  const heard = [];
  await new Promise((r) => {
    port.onmessage = ({ data }) => { if (heard.push(data) === 3) r(); };
    port.postMessage(['/one', '/two', '/three']);
  });
  out.heard = heard;`),
  '/refused': page(`await navigator.serviceWorker.register('/not-there.js').catch((e) => { out.refused = e.name; });
  await tell('after', fetch('/after'));`),
};
const WORKER = `oninstall = () => skipWaiting();
onactivate = (e) => e.waitUntil(clients.claim());
onfetch = (e) => {
  const made = new Response('by the worker', { headers: { 'content-type': 'text/x-made' } });
  if (e.request.url.endsWith('/made')) e.respondWith(made);
  if (e.request.url.endsWith('/passed')) e.respondWith(fetch(e.request));
};`;
const script = (text) => [200, { 'content-type': 'text/javascript' }, text];
const ANSWERS = {
  '/worker.js': script(WORKER),
  '/caching.js': script(`importScripts('/part.js');
    oninstall = (e) => e.waitUntil(caches.open('c').then((c) => c.addAll(PARTS)));
    onactivate = (e) => e.waitUntil(clients.claim());
    onmessage = async ({ data, ports }) => {
      const c = await caches.open('c');
      const kept = await Promise.all(PARTS.map(async (p) => (await c.match(p)).text()));
      ports[0].postMessage([data, ...kept]);
    };`),
  '/part.js': script("const PARTS = ['/part-a', '/part-b'];"),
  '/module.js': script(`import { word } from '/word.js';
    oninstall = () => skipWaiting();
    onactivate = (e) => e.waitUntil((async () => {
      await clients.claim();
      const text = await (await fetch('/asked-by-the-worker')).text();
      for (const c of await clients.matchAll()) c.postMessage([word, text]);
    })());`),
  '/word.js': script("export const word = 'imported';"),
  '/shared.js': script(`onconnect = ({ ports: [port] }) => {
    port.onmessage = async ({ data }) => {
      for (const path of data) port.postMessage(await (await fetch(path)).text());
    };
  };`),
  '/not-there.js': [404, { 'content-type': 'text/plain' }, 'nothing'],
  '/moved': [307, { location: '/there' }],
  '/nowhere': [307, { 'content-type': 'text/x-nowhere' }, 'no location'],
};

function answer(request, response) {
  const send = (status, headers, body) => response.writeHead(status, headers).end(body);
  if (PAGES[request.url]) {
    const hint = 'Sec-CH-UA-Bitness';
    const critical = request.url === '/critical' && { 'Accept-CH': hint, 'Critical-CH': hint };
    return send(200, { 'content-type': 'text/html', ...critical }, PAGES[request.url]);
  }
  if (request.url === '/tagged') {
    const tag = { etag: '"1"' };
    if (request.headers['if-none-match']) return send(304, tag);
    return send(200, { ...tag, 'content-type': 'text/x-tagged' }, 'tagged');
  }
  return send(...(ANSWERS[request.url] ?? [200, { 'content-type': 'text/plain' }, `ok ${request.url}`]));
}

async function site(t) {
  const server = http.createServer(answer);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const store = Store.temporary();
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.remove();
  });
  const home = `http://127.0.0.1:${server.address().port}`;
  const all = (id) => store.all('SELECT * FROM requests WHERE instance=? ORDER BY id', id);
  const result = (id) => {
    const sent = all(id).find((r) => r.url.endsWith('/result'));
    return sent && JSON.parse(store.get(sent.req_body));
  };
  const replay = (id) => capture(store, store.instance(id).url, { headless: true, replay: store.instance(id) });
  const statuses = (id) =>
    all(id)
      .filter((r) => r.type === 'Document')
      .map((r) => r.status);
  return { store, home, all, result, replay, statuses };
}

test('a page that the browser asked for twice runs in the replay', { skip, timeout: 100000 }, async (t) => {
  const { store, home, result, replay, statuses } = await site(t);
  const id = await capture(store, `${home}/critical`, { headless: true });
  assert.deepEqual(statuses(id), [307, 200], 'the browser did not ask again');
  const again = await replay(id);
  assert.deepEqual(result(again), { ran: 'yes' });
  assert.deepEqual(statuses(again), [200]);
});

test(
  'the same for a session that was watched without the debugging interface',
  { skip, timeout: 100000 },
  async (t) => {
    const { store, home, result, replay } = await site(t);
    const id = await captureQuiet(store, `${home}/critical`, { args: ['--headless=new'] });
    assert.deepEqual(result(await replay(id)), { ran: 'yes' });
  },
);

const WITH_WORKERS = ['/worker', '/worker-with-a-cache', '/worker-of-modules', '/shared', '/refused'];
for (const path of ['/answers', ...WITH_WORKERS])
  test(`answers of ${path} are the same in the replay`, { skip, timeout: 100000 }, async (t) => {
    const { store, home, all, result, replay } = await site(t);
    const id = await capture(store, home + path, { headless: true });
    assert.ok(result(id), 'the page sent no result');
    const empty = all(id).filter((r) => r.status === 200 && !store.get(r.resp_body).length);
    assert.deepEqual(empty, [], 'an answer was saved without its content');
    const again = await replay(id);
    assert.deepEqual(result(again), result(id));
    assert.deepEqual(store.all("SELECT detail FROM gaps WHERE instance=? AND what LIKE 'replay-%'", again), []);
  });

test(
  'a worker whose script the recording lacks is told, and nothing is made up',
  { skip, timeout: 100000 },
  async (t) => {
    const { store, home, result, replay } = await site(t);
    const id = await capture(store, `${home}/worker`, { headless: true });
    assert.ok(result(id), 'the page sent no result');
    store.db.prepare("DELETE FROM requests WHERE instance=? AND url LIKE '%/worker.js'").run(id);
    const again = await replay(id);
    assert.equal(result(again), undefined);
    const misses = store.all("SELECT detail FROM gaps WHERE instance=? AND what='replay-miss'", again);
    assert.ok(misses.some(({ detail }) => detail === `GET ${home}/worker.js`), JSON.stringify(misses)); // prettier-ignore
  },
);
