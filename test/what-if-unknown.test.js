// One field of each sort: what follows from the changed answer directly, what goes through a call whose recorded result
// a replay gives back, and what has nothing to do with it. No field that follows may be passed over in silence.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { serve, skip } from './c1-page.js';

const SCRIPT = `(async () => {
  const early = localStorage.getItem('l');
  const cores = navigator.hardwareConcurrency;
  document.cookie = 'c=' + cores;
  localStorage.setItem('l', cores);
  localStorage.named = cores;
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 128 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new TextEncoder().encode('cores ' + cores);
  const closed = [...new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes))].join('-');
  const canvas = document.createElement('canvas');
  canvas.getContext('2d').fillRect(0, 0, cores, cores);
  const body = {
    plain: cores, closed, cookie: document.cookie, stored: localStorage.getItem('l'), named: localStorage.named,
    drawn: canvas.toDataURL(), early, width: screen.width, other: 'x',
  };
  fetch('/in', { method: 'POST', body: JSON.stringify(body) });
})();`;

test(
  'fields that follow the change through a recorded result are not called the same',
  { skip, timeout: 240000 },
  async (t) => {
    const home = await serve(t, {
      '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/s.js"></script>'],
      '/s.js': ['text/javascript', SCRIPT],
    });
    const store = Store.temporary();
    t.after(() => store.remove());
    const { call } = harness(store, { typed: true });
    const [{ id }] = await call('capture', { url: `${home}/`, headless: true });
    const cores = { id, api: 'Navigator.hardwareConcurrency', value: '3' };
    const got = await call('what_if', cores);
    assert.ok(got.changed, JSON.stringify(got));
    // The cookie that the page wrote is a field of its own: "(cookie) http://127.0.0.1:1234/ c".
    const nameOf = (name) => (name.startsWith('(cookie) ') ? 'written cookie' : name.split('.').at(-1));
    const fieldsOf = (list) => list.items.map((i) => nameOf(i.name)).sort();
    assert.equal(got.replays, 4);
    // The browser works these out anew. The key is a new one each time, so what was encrypted cannot be told.
    assert.deepEqual(
      fieldsOf(got.changed),
      ['cookie', 'drawn', 'named', 'plain', 'stored', 'written cookie'],
      JSON.stringify(got),
    );
    assert.deepEqual(fieldsOf(got.not_known), ['closed'], JSON.stringify(got.not_known));
    const because = Object.fromEntries(got.not_known.results.items.map((r) => [r.api, r.because]));
    for (const api of ['SubtleCrypto.encrypt', 'Document.cookie']) assert.match(because[api], /something else in/, api);
    assert.match(because['HTMLCanvasElement.toDataURL'], /does not hold everything/);

    const claim = async (where, expect) => {
      const { result, why } = await call('test', { ...cores, expect, where });
      return `${result}: ${why}`;
    };
    assert.match(await claim('closed', 'same'), /^undecided/);
    assert.match(await claim('stored', 'same'), /^fail/);
    assert.match(await claim('other', 'same'), /^pass/);
    const width = await call('test', { id, api: 'Screen.width', value: '999', expect: 'same', where: 'other' });
    assert.equal(width.result, 'pass', JSON.stringify(width));
  },
);
