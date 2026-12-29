// The probe map says when a page read more values than are compared, as follow does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { shop, Site } from './shop.js';

const MOST_VALUES = 20000; // Of one page, src/flows.js

test('a reading behind the limit is not simply called nowhere', async (t) => {
  const { call, file } = desk(t);
  const site = new Site();
  const at = site.script('https://a.example/a.js', 'function fill(){}\nfunction ask(){}');
  for (let n = 0; n <= MOST_VALUES; n++) site.read(at(1), 'Storage', 'getItem', `stored value number ${n}`);
  site.read(at(2), 'Navigator', 'get userAgent', 'Agent of the page 91.7');
  const body = JSON.stringify({ agent: 'Agent of the page 91.7' });
  site.request(at(2), 'https://a.example/in', { method: 'POST', body });
  const recording = file('a.c1rec', site.end());

  const { items, gaps } = await call('probe_map', { recording, api: 'userAgent', went: 'nowhere' });
  assert.equal(items.length, 1);
  assert.match(items[0].missing, /not compared/);
  assert.match(JSON.stringify(gaps), /more values than are compared/);
});

test('a map that compared everything says nothing of it', async (t) => {
  const { call, file } = desk(t);
  const { items, gaps } = await call('probe_map', { recording: file('a.c1rec', shop()) });
  assert.ok(items.length && items.every((i) => i.missing === undefined));
  assert.deepEqual(gaps, []);
});
