// A recording can lack the page itself. The browser then shows its own page that says so, and a replay does not wait for
// that one: it plays a game and asks for the address again and again (197).
import assert from 'node:assert/strict';
import test from 'node:test';
import { skip } from './c1-page.js';
import { capture } from '../src/capture.js';
import { Store } from '../src/store.js';

test('a replay without the page ends at once', { skip, timeout: 60_000, todo: 'Payload explanation check' }, async (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  const url = 'https://shop.example/start';
  const id = store.insert('instances', { label: 'x', url, started: '', ended: '2027', config: '{}' });
  const replay = store.instance(id);
  const made = await capture(store, url, { replay, headless: true, recorded: () => {}, timeout: 25_000 });
  const gaps = store.all('SELECT what, detail FROM gaps WHERE instance=?', made);
  const misses = gaps.filter((g) => g.what === 'replay-miss');
  assert.equal(misses.length, 1, JSON.stringify(gaps));
  assert.ok(gaps.some((g) => g.what === 'navigate'));
  assert.ok(!gaps.some((g) => g.what === 'timeout'));
}); // prettier-ignore
