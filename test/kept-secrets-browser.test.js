// A capture keeps no recording. What its page only wrote into a store is hidden from agents all the same.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip } from './c1-page.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const VALUES = {
  local: 'lcl7Lk2Qw9Zx4Vb',
  byName: 'nme8Rt5Yp1Nm6Hd',
  session: 'ssn3Gf0Js8Wq2Uc',
  cookie: 'cok5Bv1Kj7Tz9Xa',
};
const OPEN = 'opn4Mq6Ds0Pe2Lr'; // The page made this one up and keeps it nowhere.

// One session for all of them, and what `search` shows beside the name of each.
async function captured(t) {
  const code = `const values = ${JSON.stringify({ ...VALUES, open: OPEN })};
    localStorage.setItem('a', values.local);
    localStorage.b = values.byName;
    sessionStorage.setItem('c', JSON.stringify({ user: values.session }));
    document.cookie = 'd=' + values.cookie + '; max-age=0';
    for (const name in values) fetch('/sent', { method: 'POST', body: JSON.stringify({ ['mark-' + name]: values[name] }) });`;
  const page = `<!doctype html><title>t</title><link rel=icon href="data:,"><script src=/a.js></script>`;
  const home = await serve(t, { '/': ['text/html', page], '/a.js': ['text/javascript', code] });
  const store = Store.temporary();
  t.after(() => store.remove());
  const { call } = harness(store, { typed: true, mask: true });
  await call('capture', { url: `${home}/`, headless: true });
  return async (name) => {
    const { total, recordings } = await call('search', { text: `mark-${name}` });
    assert.ok(total > 0, name);
    return JSON.stringify(recordings);
  };
}

test('what a page only wrote is hidden in a capture', { skip, timeout: 60000 }, async (t) => {
  const shown = await captured(t);
  assert.ok((await shown('open')).includes(OPEN));
  for (const name of ['local', 'session', 'cookie']) assert.ok(!(await shown(name)).includes(VALUES[name]), name);
  await t.test('also by the name of a property', async () => {
    assert.ok(!(await shown('byName')).includes(VALUES.byName));
  });
});

// The page makes a request and puts its answer into a cache. Only objects are given, so the engine has to say which.
for (const [name, put] of [
  ['by its address', `cache.put('/me', answer)`],
  ['with a request', `cache.put(new Request('/me'), answer)`],
])
  test(`an answer that goes into a cache ${name} is hidden`, { skip, timeout: 60000 }, async (t) => {
    const code = `(async () => {
      const [cache, answer] = [await caches.open('c'), await fetch('/me')];
      const { token } = await answer.clone().json();
      await ${put};
      fetch('/sent', { method: 'POST', body: JSON.stringify({ 'mark-cached': token }) });
    })();`;
    const home = await serve(t, {
      '/': ['text/html', `<!doctype html><title>t</title><link rel=icon href="data:,"><script>${code}</script>`],
      '/me': ['application/json', JSON.stringify({ token: VALUES.local })],
    });
    const store = Store.temporary();
    t.after(() => store.remove());
    const { call } = harness(store, { typed: true, mask: true });
    await call('capture', { url: `${home}/`, headless: true });
    const { recordings } = await call('search', { text: 'mark-cached' });
    assert.match(JSON.stringify(recordings), /mark-cached\\":\\"/, 'the page sent it');
    assert.ok(!JSON.stringify(recordings).includes(VALUES.local));
  });

// Nobody saw this text being put there, as if an earlier visit had done it: a blob is no text.
const READERS = {
  json: async (r) => (await r.json()).token,
  text: async (r) => JSON.parse(await r.text()).token,
  bytes: async (r) => JSON.parse(new TextDecoder().decode(await r.arrayBuffer())).token,
  stream: async (r) => JSON.parse(new TextDecoder().decode((await r.body.getReader().read()).value)).token,
  blob: async (r) => JSON.parse(await (await r.blob()).text()).token,
};
for (const [names, todo] of [[['json', 'text', 'bytes']], [['stream', 'blob'], 'comes with build 54']])
  test(
    `what a page reads out of a cache with ${names.join(', ')} is hidden`,
    { skip, todo, timeout: 60000 },
    async (t) => {
      const tokens = Object.fromEntries(names.map((name, n) => [name, Object.values(VALUES)[n]]));
      const code = `(async () => {
      const cache = await caches.open('c');
      const readers = { ${names.map((name) => `${name}: ${READERS[name]}`)} };
      for (const [name, token] of Object.entries(${JSON.stringify(tokens)})) {
        await cache.put('/' + name, new Response(new Blob([JSON.stringify({ token })])));
        const read = await readers[name](await cache.match('/' + name));
        await fetch('/sent', { method: 'POST', body: JSON.stringify({ ['mark-' + name]: read }) });
      }
    })();`;
      const page = `<!doctype html><title>t</title><link rel=icon href="data:,"><script src=/a.js></script>`;
      const home = await serve(t, { '/': ['text/html', page], '/a.js': ['text/javascript', code] });
      const store = Store.temporary();
      t.after(() => store.remove());
      const { call } = harness(store, { typed: true, mask: true });
      await call('capture', { url: `${home}/`, headless: true });
      for (const [name, value] of Object.entries(tokens)) {
        const { total, recordings } = await call('search', { text: `mark-${name}` });
        assert.ok(total > 0, name);
        const sent = JSON.stringify(recordings).split(`mark-${name}`).slice(1).join();
        assert.ok(!sent.includes(value), name);
      }
    },
  );
