import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { capture } from '../src/capture.js';
import { diff, fields } from '../src/diff.js';
import { clear } from './clear.js';
import { serve } from './fixture.js';

test('capture, diff and offline replay', { timeout: 240000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
    store = new Store(dir),
    site = await serve();
  t.after(async () => {
    await site.close();
    store.close();
    await clear(t, dir);
  });
  const base = { headless: true, idle: 700, timeout: 15000 };
  const a = [
    await capture(store, site.url, { ...base, args: ['--lang=en-US'] }),
    await capture(store, site.url, { ...base, args: ['--lang=en-US'] }),
  ];
  const b = [
    await capture(store, site.url, { ...base, args: ['--lang=fr'] }),
    await capture(store, site.url, { ...base, args: ['--lang=fr'] }),
  ];
  const reqs = (id) => store.all('SELECT * FROM requests WHERE instance=? ORDER BY id', id);
  const gaps = (id) => store.all('SELECT what, detail FROM gaps WHERE instance=?', id);

  await t.test('records every request with bodies, wire headers and redirect hops', () => {
    const r = reqs(a[0]),
      by = (p) => r.find((x) => new URL(x.url).pathname === p);
    assert.equal(by('/redirect').status, 302);
    assert.equal(store.get(by('/seed').resp_body).toString(), 'seed-value');
    assert.equal(store.get(by('/worker').resp_body).toString(), 'worker-value');
    assert.match(by('/').resp_headers, /HttpOnly/);
    assert.match(by('/submit').req_headers, /a=1.*js=1/);
    assert.ok(by('/submit').req_body && by('/submit').initiator.includes('stack'));
    assert.deepEqual(gaps(a[0]), []);
  });
  await t.test('records eval, Function, blob worker and wasm code', () => {
    const s = store.all('SELECT * FROM scripts WHERE instance=?', a[0]);
    const has = (kind, text) => s.some((x) => x.kind === kind && store.get(x.hash).includes(text));
    assert.ok(has('eval', 'from-eval'));
    assert.ok(has('eval', 'from-function'));
    assert.ok(has('blob', 'from-worker'));
    assert.ok(has('wasm', Buffer.from([0, 97, 115, 109])));
    assert.ok(store.search('from-worker').length);
  });
  await t.test('separates constant, machine and signal fields', () => {
    const d = diff(store, a, b),
      kind = (n) => d.find((x) => x.field.endsWith(n))?.kind;
    assert.equal(kind('(b64).wasm'), 'constant');
    assert.equal(kind('(b64).canvas'), 'constant', 'Brave must not randomise canvas between runs');
    assert.equal(kind('(b64).lang'), 'machine');
    assert.equal(kind('(b64).rand'), 'signal');
    assert.equal(kind('(b64).now'), 'signal');
  });
  await t.test('replays offline with the server gone, with repeatable output', async () => {
    await site.close();
    const n = site.hits.length,
      src = store.instance(a[0]);
    const r = [
      await capture(store, src.url, { ...base, args: ['--lang=en-US'], replay: src }),
      await capture(store, src.url, { ...base, args: ['--lang=en-US'], replay: src }),
    ];
    assert.deepEqual(gaps(r[0]), []);
    assert.equal(site.hits.length, n);
    const [x, y] = r.map((i) => fields(store, i)),
      k = (s) => Object.keys(x).find((f) => f.endsWith(s));
    assert.equal(x[k('(b64).seed')], 'seed-value');
    assert.equal(x[k('(b64).rand')], y[k('(b64).rand')]);
  });
});
