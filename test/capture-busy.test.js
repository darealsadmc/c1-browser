// A page whose thread is busy tells nothing, as a page that is done does. The capture must not end in between, and a
// page or worker that never gets free must not hold it for long.
import assert from 'node:assert/strict';
import test from 'node:test';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';
import { serve, skip } from './c1-page.js';

const page = (code) => [
  'text/html',
  `<!doctype html><title>t</title><link rel=icon href="data:,"><script>${code}</script>`,
];
const busy = (ms) => `const until = Date.now() + ${ms}; while (Date.now() < until);`;
const SENDS = "fetch('/result', { method: 'POST', body: 'done' })";
const WAITS = 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)';

async function visit(t, code) {
  const home = await serve(t, { '/': page(code), '/result': ['text/plain', 'ok'] });
  const store = Store.temporary();
  t.after(() => store.remove());
  const began = Date.now();
  const id = await capture(store, `${home}/`, { headless: true, idle: 1000, timeout: 40000 });
  const sent = store.all("SELECT * FROM requests WHERE instance=? AND method='POST'", id).length;
  const gaps = store.all('SELECT what FROM gaps WHERE instance=?', id).map((g) => g.what);
  return { sent, gaps, took: Date.now() - began };
}

test('a page that is busy for longer than the rest it is given is waited for', { skip, timeout: 60000 }, async (t) => {
  const { sent, gaps } = await visit(t, `onload = () => setTimeout(() => { ${busy(4000)} ${SENDS}; }, 100);`);
  assert.deepEqual([sent, gaps], [1, []]);
});

test('a page that never gets free ends the capture all the same', { skip, timeout: 60000 }, async (t) => {
  const { took, gaps } = await visit(t, 'onload = () => setTimeout(() => { for (;;); }, 100);');
  t.diagnostic(`${took} ms`);
  assert.ok(took < 35000, `${took} ms`);
  assert.ok(gaps.includes('busy'), 'the session says that it was cut');
});

test('a worker that waits for good holds nobody', { skip, timeout: 60000 }, async (t) => {
  const code = `new Worker(URL.createObjectURL(new Blob([${JSON.stringify(WAITS)}]))); ${SENDS};`;
  const { sent, took } = await visit(t, code);
  t.diagnostic(`${took} ms`);
  assert.equal(sent, 1);
  assert.ok(took < 10000, `${took} ms`);
});
