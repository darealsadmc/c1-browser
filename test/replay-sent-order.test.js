// `test` in the browser: one answer of the browser changes the order of requests, and one changes nothing. The second
// must stay the same however often it is tried, also where a page sends many requests at once.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip } from './c1-page.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const TIMES = 3;
const FORMS = {
  'one after another': `const few = navigator.hardwareConcurrency < 4;
    for (const name of few ? ['b', 'a', 'c'] : ['a', 'b', 'c']) fetch('/' + name);`,
  'each after the answer of the one before': `const few = navigator.hardwareConcurrency < 4;
    (async () => { for (const name of few ? ['c', 'a', 'b'] : ['a', 'b', 'c']) await (await fetch('/' + name)).text(); })();`,
  'from timers': `const few = navigator.hardwareConcurrency < 4;
    ['a', 'b', 'c'].forEach((name, n) => setTimeout(() => fetch('/' + name), 20 + 30 * (few ? 2 - n : n)));`,
  'in a worker': `new Worker(URL.createObjectURL(new Blob([\`const few = navigator.hardwareConcurrency < 4;
    for (const name of few ? ['b', 'a'] : ['a', 'b']) fetch('\${location.origin}/' + name);\`])));`,
  'thirty at once, beside a worker': `const few = navigator.hardwareConcurrency < 4;
    new Worker(URL.createObjectURL(new Blob([\`for (let n = 0; n < 9; n++) fetch('\${location.origin}/w' + n)\`])));
    const names = Array.from({ length: 30 }, (_, n) => 'r' + n);
    if (few) names.push(names.shift());
    for (const name of names) fetch('/' + name);`,
};

for (const [name, code] of Object.entries(FORMS))
  test(`requests ${name}: another order is told, and none that nobody changed`, { skip, timeout: 200000 }, async (t) => {
    const script = `screen.colorDepth;\n${code}`;
    const page = `<!doctype html><title>t</title><link rel=icon href="data:,"><script>${script}</script>`;
    const home = await serve(t, { '/': ['text/html', page] });
    const store = Store.temporary();
    t.after(() => store.remove());
    const { call } = harness(store, { typed: true });
    const [{ id }] = await call('capture', { url: `${home}/`, headless: true });
    const results = [];
    for (let n = 0; n < TIMES; n++) {
      const none = await call('test', { id, api: 'Screen.colorDepth', value: '30', expect: 'same' });
      results.push([none.result, none.changed.items]);
    }
    assert.deepEqual(results, Array(TIMES).fill(['pass', []]));
    const api = `${name === 'in a worker' ? 'Worker' : ''}Navigator.hardwareConcurrency`;
    const moved = await call('test', { id, api, value: '3', expect: 'same' });
    assert.equal(moved.result, 'fail', JSON.stringify(moved));
    assert.ok(moved.changed.items.every((i) => i.name.endsWith('(order of requests)')), JSON.stringify(moved.changed));
    assert.ok(moved.changed.total <= 2, JSON.stringify(moved.changed));
  }); // prettier-ignore
