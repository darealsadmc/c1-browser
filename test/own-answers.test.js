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
};
const WORKER = `oninstall = () => skipWaiting();
onactivate = (e) => e.waitUntil(clients.claim());
onfetch = (e) => {
  const made = new Response('by the worker', { headers: { 'content-type': 'text/x-made' } });
  if (e.request.url.endsWith('/made')) e.respondWith(made);
  if (e.request.url.endsWith('/passed')) e.respondWith(fetch(e.request));
};`;
const ANSWERS = {
  '/worker.js': [200, { 'content-type': 'text/javascript' }, WORKER],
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
  return { store, home, result, replay, statuses };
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

for (const [path, todo] of [['/answers'], ['/worker', 'the page of a service worker sends no result in the replay']])
  test(`answers of ${path} are the same in the replay`, { skip, todo, timeout: 100000 }, async (t) => {
    const { store, home, result, replay } = await site(t);
    const id = await capture(store, home + path, { headless: true });
    assert.ok(result(id), 'the page sent no result');
    assert.deepEqual(result(await replay(id)), result(id));
  });
