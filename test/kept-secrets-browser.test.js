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
  await t.test('also by the name of a property', { todo: 'needs build 52' }, async () => {
    assert.ok(!(await shown('byName')).includes(VALUES.byName));
  });
});
