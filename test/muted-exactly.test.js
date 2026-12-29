// A muted source hides what comes from it and nothing else.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { filterOf } = await pageModule('filter.js');
const { Sources, sourcesOf } = await pageModule('pins.js');
const { setGiven } = await pageModule('names.js');

const read = (fn, url = 'https://a.example/x.js') => ({ kind: 'take', name: 'Screen.width', who: { url, fn } });

function hiddenBy(muted, items) {
  const kept = new Map();
  const sources = new Sources({ getItem: (key) => kept.get(key) ?? null, setItem: (key, v) => kept.set(key, v) });
  sources.toggle('a.example', 'muted', sourcesOf(muted).at(-1));
  const fits = filterOf(sources.hiding('a.example').join(' '));
  return items.filter((item) => !fits(item)).map((item) => item.who.fn);
}

test('muting a function leaves others of the same file and of other files', () => {
  const items = [read('t'), read('t2'), read('o.t'), read('t', 'https://cdn.a.example/x.js')];
  assert.deepEqual(hiddenBy(items[0], items), ['t']);
});

test('also one whose name differs only in the case of its letters', () => {
  const items = [read('t'), read('T')];
  assert.deepEqual(hiddenBy(items[0], items), ['t']);
});

test('also one that somebody gave a name afterwards', () => {
  const item = { ...read('t'), who: { ...read('t').who, script: 7, range: [10, 20] } };
  const others = [item, read('T'), read('makeToken')];
  setGiven([{ script: 7, start: 10, name: 'makeToken' }]);
  try {
    assert.deepEqual(hiddenBy(item, others), ['t']);
  } finally {
    setGiven([]);
  }
});
