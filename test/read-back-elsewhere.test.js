// A page encrypts what it read and sends that. The key is a new one in each run, so a replay gives the recorded
// result, and with another answer or other code the page sends the same as before. Neither probe_map nor try_script may
// take that for a proof. A cookie that the page wrote is a result by itself, so there the change is seen.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { serve, skip } from './c1-page.js';

const SEALED = `(async () => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 128 }, true, ['encrypt']);
  const bytes = new TextEncoder().encode('c=' + navigator.hardwareConcurrency);
  const kept = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, key, bytes);
  fetch('/in', { method: 'POST', body: JSON.stringify({ kept: [...new Uint8Array(kept)].join('-') }) });
})();`;
const COOKIE = `(() => {
  document.cookie = 'c=' + navigator.hardwareConcurrency;
  fetch('/in', { method: 'POST', body: JSON.stringify({ kept: document.cookie }) });
})();`;

// An agent gets words of an answer with where they come from.
const wordOf = (value) => value.text ?? value;

// What C1 says of a page with this script: another number of cores, the script written anew, another script.
async function askedAbout(t, script) {
  const home = await serve(t, {
    '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/s.js"></script>'],
    '/s.js': ['text/javascript', script],
  });
  const store = Store.temporary();
  t.after(() => store.remove());
  const { call } = harness(store, { typed: true });
  await call('watch', { url: `${home}/`, seconds: 3, headless: true });
  const [{ id }] = store.all('SELECT id FROM instances');
  const map = await call('probe_map', { recording: String(id), api: 'hardwareConcurrency', try: 1 });
  const scripts = store.all('SELECT id, hash FROM scripts WHERE instance=?', id);
  const of = `${id}:${scripts.find((s) => String(store.get(s.hash)) === script).id}`;
  const same = await call('try_script', { script: of, code: script.replace('() => {', '() => {\n') });
  const other = await call('try_script', { script: of, code: script.replace("'c='", "'c=x'") });
  return { tried: map.items[0].tried, same, other };
}

test('a result of the recording that hides a change is no proof elsewhere', { skip, timeout: 200000 }, async (t) => {
  const { tried, same, other } = await askedAbout(t, SEALED);
  assert.equal(tried.matters, undefined, JSON.stringify(tried));
  assert.match(tried.missing, /not known/);
  assert.equal(wordOf(same.result), 'same', JSON.stringify(same));
  assert.equal(wordOf(other.result), 'undecided', JSON.stringify(other));
  assert.match(other.why, /SubtleCrypto\.encrypt/);
});

test('a cookie that the page wrote shows the change by itself', { skip, timeout: 200000 }, async (t) => {
  const { tried, same, other } = await askedAbout(t, COOKIE);
  assert.equal(tried.matters, true, JSON.stringify(tried));
  assert.equal(wordOf(same.result), 'same', JSON.stringify(same));
  assert.equal(wordOf(other.result), 'different', JSON.stringify(other));
});
