// Which answers of the browser matter to a page, found out by giving it others in a replay.
// Needs a build that can replay.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { serve, skip } from './c1-page.js';

const CODE = `
const cores = navigator.hardwareConcurrency;
const width = screen.width;
if (navigator.language === 'xx') screen.height;
fetch('/in', { method: 'POST', body: JSON.stringify({ load: (cores * 7919 + 13).toString(36) }) });`;

test(
  'an answer that is packed beyond recognition still shows that it matters',
  { skip, timeout: 120000 },
  async (t) => {
    const home = await serve(t, {
      '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/s.js"></script>'],
      '/s.js': ['text/javascript', CODE],
    });
    const store = Store.temporary();
    t.after(() => store.remove());
    const { call } = harness(store, { typed: true });
    await call('watch', { url: `${home}/`, seconds: 3, headless: true });
    const [{ id }] = store.all('SELECT id FROM instances');
    const steps = [];
    const map = await call('probe_map', { recording: String(id), try: 3 }, (...s) => steps.push(s));
    const told = Object.fromEntries(map.items.map((p) => [p.api, p]));
    const cores = told['Navigator.hardwareConcurrency'];
    assert.equal(cores.into, undefined, 'nobody can recognise it in what was sent');
    assert.equal(cores.tried.matters, true, JSON.stringify(cores.tried));
    assert.match(cores.tried.fields[0].in.field, /load$/);
    assert.equal(told['Screen.width'].tried.matters, false, JSON.stringify(told['Screen.width'].tried));
    assert.equal(told['Navigator.language'].tried.matters, false);
    assert.equal(steps.length, 4);
  },
);
