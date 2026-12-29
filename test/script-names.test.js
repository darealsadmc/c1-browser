// One name for a script in every view, also when it has no file of its own, and CPU time that nobody recorded.
import assert from 'node:assert/strict';
import test from 'node:test';
import { codeName, spot } from '../src/names.js';
import { Session } from '../src/session.js';
import { slice } from '../src/slice.js';
import { readable } from '../src/unwrap.js';
import { HOME, Site } from './shop.js';

function page() {
  const site = new Site();
  site.request(null, HOME);
  const first = site.script(HOME, 'function early(){}', { line: 0, column: 8335 });
  site.script(HOME, 'function later(){}', { line: 14, column: 0 });
  const from = site.script('https://cdn.example/lib/pack.js', 'function make(){}');
  site.script('', 'function made(){}', { type: 1, stack: from(1) });
  site.read(first(1), 'Screen', 'get width', 1920);
  const session = new Session();
  session.feed(site.end());
  session.end();
  return session;
}

test('inline scripts are told apart by their place, made ones by who made them', () => {
  const { scripts, items } = page();
  assert.deepEqual(scripts.map(codeName), [
    ['(inline):1:8336', 'shop.example/start'],
    ['(inline):15:1', 'shop.example/start'],
    ['pack.js', 'cdn.example/lib'],
    ['VM3', 'eval by make pack.js:1:1'],
  ]);
  assert.match(spot(items.find((i) => i.kind === 'take').who), /^\(inline\):1:\d+$/);
});

test('without recorded CPU time a script has none, which is not 0 ms', () => {
  const { items } = page();
  const zero = Math.min(...items.map((i) => i.at));
  const rows = (list) => slice({ items: list, totals: [], uploads: new Map(), zero }, 'scripts').rows;
  assert.ok(rows(items).length && rows(items).every((r) => !('cpu_ms' in r)));
  const { who } = items.find((i) => i.who);
  const ran = { id: 99, at: zero, kind: 'run', ms: 2.5, who, stack: [who] };
  assert.equal(rows([...items, ran]).find((r) => r.script === who.script).cpu_ms, 2.5);
});

test('a body that can be read is not called encoded, except for what is closed in it', () => {
  const closed = 'q8Zr'.repeat(12);
  assert.deepEqual(readable('{"width":1920,"id":"0e9b3715-50d2-4799-ba86-066fdd21c7ad"}'), { as: 'JSON', closed: [] });
  assert.deepEqual(readable('a=1&b=two%20words'), { as: 'form', closed: [] });
  assert.deepEqual(readable(JSON.stringify({ v: 1, data: { d: closed } })), { as: 'JSON', closed: ['data.d'] });
  for (const text of [closed, 'QUJDREVG==', '\u0001\u0002', '', 'plain words']) assert.equal(readable(text), undefined);
});
