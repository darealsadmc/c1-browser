// A replay does not read back from the browser what C1 gave it: that would hold up the news of every other request.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { Cdp } from '../src/cdp.js';
import { Store } from '../src/store.js';

// Letters outside Latin-1, because V8 names a script by its UTF-16. Large enough to be worth not sending twice.
const BIG = `window.big = 'żółć 漢字 😀';\n${'// filling\n'.repeat(20000)}`;
const FILES = {
  '/': [
    'text/html; charset=utf-8',
    `<!doctype html><title>own bytes</title><script src=/big.js></script>
     <script>new Function('return 1')(); fetch('/data').then((r) => r.text()).then((t) => { document.title = t; });</script>`,
  ],
  '/big.js': ['text/javascript; charset=utf-8', BIG],
  '/data': ['text/plain; charset=utf-8', 'done ż'],
};
const READS = ['Network.getResponseBody', 'Debugger.getScriptSource'];

test('a replay keeps the same bodies and scripts without reading them back', { timeout: 90000 }, async (t) => {
  const server = http.createServer((q, r) => {
    const [type, body] = FILES[q.url] ?? ['text/plain', ''];
    r.writeHead(FILES[q.url] ? 200 : 404, { 'content-type': type });
    r.end(body);
  });
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r);
  });
  t.after(() => server.close());
  const store = Store.temporary();
  t.after(() => store.remove());

  const asked = [];
  const send = Cdp.prototype.send;
  t.mock.method(Cdp.prototype, 'send', function (method, ...rest) {
    if (READS.includes(method)) asked.push(method);
    return send.call(this, method, ...rest);
  });
  const options = { headless: true, idle: 700, timeout: 20000 };
  const first = await capture(store, `http://127.0.0.1:${server.address().port}/`, options);
  assert.ok(
    READS.every((m) => asked.includes(m)),
    'a recording has to read both',
  );

  asked.length = 0;
  const again = await capture(store, store.instance(first).url, { ...options, replay: store.instance(first) });
  const bodies = (id) =>
    store
      .all('SELECT url, resp_body FROM requests WHERE instance=? AND status=200 ORDER BY url', id)
      .map((r) => [r.url, store.get(r.resp_body).toString('utf8')]);
  const scripts = (id) =>
    store
      .all('SELECT kind, hash FROM scripts WHERE instance=? ORDER BY hash', id)
      .map((s) => [s.kind, store.get(s.hash).toString('utf8')]);
  assert.deepEqual(bodies(again), bodies(first));
  assert.equal(bodies(first).length, Object.keys(FILES).length);
  assert.deepEqual(scripts(again), scripts(first));
  assert.ok(scripts(first).some(([, text]) => text === BIG));
  assert.deepEqual(asked, []);
});
