// A changed answer that goes through encryption, a cookie or storage before it is sent. A replay gives the recorded
// answer there, so the field stays as it was although it depends on the change.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { serve, skip } from './c1-page.js';

const SCRIPT = `(async () => {
  const cores = navigator.hardwareConcurrency;
  document.cookie = 'c=' + cores;
  localStorage.setItem('l', cores);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 128 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new TextEncoder().encode('cores ' + cores);
  const closed = [...new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes))].join('-');
  const body = { plain: cores, closed, cookie: document.cookie, stored: localStorage.getItem('l'), other: 'x' };
  fetch('/in', { method: 'POST', body: JSON.stringify(body) });
})();`;

test(
  'a field that depends on the change is named, or said to be unknown',
  { skip, timeout: 100000, todo: 'What-if replay' },
  async (t) => {
    const home = await serve(t, {
      '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/s.js"></script>'],
      '/s.js': ['text/javascript', SCRIPT],
    });
    const store = Store.temporary();
    t.after(() => store.remove());
    const { call } = harness(store, { typed: true });
    const [{ id }] = await call('capture', { url: `${home}/`, headless: true });
    const got = await call('what_if', { id, api: 'Navigator.hardwareConcurrency', value: '3' });
    assert.ok(got.changed, JSON.stringify(got));
    const told = JSON.stringify(got);
    assert.match(told, /plain/);
    for (const field of ['closed', 'cookie', 'stored']) assert.ok(told.includes(field), `${field}: ${told}`);
  },
);
