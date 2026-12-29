// A page writes a cookie and sends what it reads back. A replay gives the recorded cookie, so with another answer or
// other code the page sends the same as before. Neither probe_map nor try_script may take that for a proof.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { serve, skip } from './c1-page.js';

const SCRIPT = `(() => {
  document.cookie = 'c=' + navigator.hardwareConcurrency;
  fetch('/in', { method: 'POST', body: JSON.stringify({ kept: document.cookie }) });
})();`;

// An agent gets words of an answer with where they come from.
const wordOf = (value) => value.text ?? value;

test('a result of the recording that hides a change is no proof elsewhere', { skip, timeout: 200000 }, async (t) => {
  const home = await serve(t, {
    '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/s.js"></script>'],
    '/s.js': ['text/javascript', SCRIPT],
  });
  const store = Store.temporary();
  t.after(() => store.remove());
  const { call } = harness(store, { typed: true });
  await call('watch', { url: `${home}/`, seconds: 3, headless: true });
  const [{ id }] = store.all('SELECT id FROM instances');

  const map = await call('probe_map', { recording: String(id), api: 'hardwareConcurrency', try: 1 });
  const [{ tried }] = map.items;
  assert.equal(tried.matters, undefined, JSON.stringify(tried));
  assert.match(tried.missing, /not known/);

  const { id: script } = store
    .all('SELECT id, hash FROM scripts WHERE instance=?', id)
    .find((s) => String(store.get(s.hash)) === SCRIPT);
  const same = await call('try_script', { script: `${id}:${script}`, code: SCRIPT.replace('(() => {', '(() => {\n') });
  assert.equal(wordOf(same.result), 'same', JSON.stringify(same));
  const other = await call('try_script', { script: `${id}:${script}`, code: SCRIPT.replace("'c='", "'c=x'") });
  assert.equal(wordOf(other.result), 'undecided', JSON.stringify(other));
  assert.match(other.why, /Document\.cookie/);
});
