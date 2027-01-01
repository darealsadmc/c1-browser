// A replay holds a message until its turn, and knows it by the name of its port. That name has to be the same when two
// scripts come in another order. Two recordings are enough to see it: no replay is needed.
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { skip } from './c1-page.js';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';

// `sends` messages through a channel of its own; how many tells the ports of the two scripts apart.
const own = (sends) => `{
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {};
  for (let n = 0; n < ${sends}; n++) port2.postMessage(n);
}`;
const loop = (sends) => `for (let k = 1; k <= 2; k++) ${own(`${sends} * k`)}`;
// The port goes through the page first, so it is another one when it arrives.
const sent = (sends) => `{
  const { port1, port2 } = new MessageChannel();
  addEventListener('message', ({ data, ports: [port] }) => { if (data === ${sends}) port.onmessage = () => {}; });
  postMessage(${sends}, '*', [port1]);
  for (let n = 0; n < ${sends}; n++) port2.postMessage(n);
}`;
const inWorker = (sends) => `new Worker(URL.createObjectURL(new Blob([${JSON.stringify(own(sends))}])));${own(sends)}`;

// How many messages came to each port, when /a.js and /b.js take so long.
async function portsOf(t, scripts, delays, before = '') {
  const server = http.createServer((q, r) => {
    const n = ['/a.js', '/b.js'].indexOf(q.url);
    const page =
      '<!doctype html><link rel=icon href="data:,"><script src=/helper.js></script>' +
      '<script async src=/a.js></script><script async src=/b.js></script>';
    r.setHeader('content-type', n < 0 ? 'text/html' : 'text/javascript');
    if (q.url === '/helper.js') return r.setHeader('content-type', 'text/javascript').end(before);
    setTimeout(() => r.end(n < 0 ? page : scripts[n]), n < 0 ? 0 : delays[n]);
  });
  await new Promise((r) => {
    server.listen(0, '127.0.0.1', r);
  });
  const store = Store.temporary();
  t.after(() => {
    server.close();
    store.remove();
  });
  const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, { headless: true, idle: 1500 });
  const { order } = JSON.parse(store.instance(id).config);
  const counts = {};
  for (const { turns } of JSON.parse(store.get(order).toString('utf8')))
    for (const [what, n] of turns) {
      if (!what.startsWith('message MessagePort.onmessage')) continue;
      const name = what.replace(/127\.0\.0\.1:\d+/, 'HOST');
      counts[name] = (counts[name] ?? 0) + n;
    }
  return counts;
}

for (const [name, make] of Object.entries({
  'of each script': own,
  'made in a loop': loop,
  'beside those of a worker': inWorker,
}))
  test(
    `the ports ${name} keep their names when the scripts come in another order`,
    { skip, timeout: 90000 },
    async (t) => {
      const scripts = [make(1), make(3)];
      const first = await portsOf(t, scripts, [50, 900]);
      assert.ok(Object.keys(first).length > 1, JSON.stringify(first));
      assert.deepEqual(await portsOf(t, scripts, [50, 900]), first, 'the same order gives the same names');
      await t.test('in the other order', async () => {
        assert.deepEqual(await portsOf(t, scripts, [900, 50]), first);
      });
    },
  );
// One function of the page works for both scripts.
const shared = (sends) => `channel(${sends});`;
const HELPER = `function channel(sends) ${own('sends')}`;
for (const [name, make, before] of [
  ['that one function makes for two scripts', shared, HELPER],
  ['that came with a message', sent, ''],
])
  test(
    `the ports ${name} keep their names when the scripts come in another order`,
    { skip, todo: 'comes with build 54', timeout: 90000 },
    async (t) => {
      const scripts = [make(1), make(3)];
      const first = await portsOf(t, scripts, [50, 900], before);
      assert.equal(Object.keys(first).length, 2, JSON.stringify(first));
      assert.deepEqual(await portsOf(t, scripts, [900, 50], before), first);
    },
  );
test('ports that came with a message have names of their own', { skip, timeout: 60000 }, async (t) => {
  const counts = await portsOf(t, [sent(1), sent(3)], [50, 900]);
  assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), 4, JSON.stringify(counts)); // prettier-ignore
  await t.test('one for each', () => {
    assert.deepEqual(Object.values(counts).toSorted(), [1, 3]);
  });
});
