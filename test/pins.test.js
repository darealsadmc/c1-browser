// Pinned and muted sources: what is remembered, and that a muted one hides exactly itself.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { Sources, sourcesOf, termFor } = await pageModule('pins.js');
const { filterOf } = await pageModule('filter.js');

class Memory {
  #all = new Map();
  getItem = (key) => this.#all.get(key) ?? null;
  setItem = (key, value) => this.#all.set(key, value);
}
const who = (fn, url) => ({ fn, url, line: 1, column: 1 });
const A = 'https://a.com/x.js';
const events = [
  { kind: 'send', url: 'https://a.com/1', who: who('go', A) },
  { kind: 'send', url: 'https://cdn.a.com/2', who: who('gone', A) },
  { kind: 'take', name: 'Screen.width', who: who('go', 'https://b.com/x.js') },
  { kind: 'take', name: 'Screen.height' },
];
const left = (query) => events.flatMap((e, n) => (filterOf(query)(e) ? [n] : []));

test('an event tells its host, script and function', () => {
  assert.deepEqual(sourcesOf(events[0]), [
    { kind: 'host', value: 'a.com' },
    { kind: 'script', value: A },
    { kind: 'function', value: `go ${A}` },
  ]);
  assert.deepEqual(sourcesOf(events[3]), []);
});

test('a source is exactly that one, not every one whose name has it in it', () => {
  const [host, script, fn] = sourcesOf(events[0]);
  assert.deepEqual([left(termFor(host)), left(termFor(script)), left(termFor(fn))], [[0], [0, 1], [0]]);
  assert.deepEqual(left(`-${termFor(fn)}`), [1, 2, 3]);
  assert.deepEqual(left('host:a.com'), [0, 1], 'without = as before');
});

test('lists are kept for each site, and a source is in one of them only', () => {
  const memory = new Memory();
  const sources = new Sources(memory);
  const [host, script] = sourcesOf(events[0]);
  sources.toggle('a.com', 'pinned', host);
  sources.toggle('a.com', 'muted', host);
  sources.toggle('a.com', 'pinned', script);
  const again = new Sources(memory);
  assert.deepEqual(again.of('a.com'), { pinned: [script], muted: [host] });
  assert.deepEqual(again.hiding('a.com'), ['-host-is:"a.com"']);
  assert.deepEqual(again.of('b.com'), { pinned: [], muted: [] });
  again.toggle('a.com', 'muted', host);
  again.toggle('a.com', 'pinned', script);
  assert.equal(memory.getItem('c1 sources'), '{}');
});

test('what another version wrote does no harm', () => {
  for (const text of [
    '7',
    '{"a.com":null}',
    '{"a.com":{"pinned":[{"kind":"x"},{"kind":"host","value":""}],"muted":3}}',
    '{',
  ]) {
    const memory = new Memory();
    memory.setItem('c1 sources', text);
    assert.deepEqual(new Sources(memory).of('a.com'), { pinned: [], muted: [] });
  }
});

test('a source with a quote in it is hidden as itself', () => {
  assert.equal(termFor({ kind: 'function', value: 'a "b" https://a.com/' }), 'func-is:"a \\"b\\" https://a.com/"');
});
