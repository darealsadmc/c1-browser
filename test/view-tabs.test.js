// Tabs over one recording: each has its own way back.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { ViewTabs, wordsOf } = await pageModule('view-tabs.js');
const place = (tab, query = '') => ({ key: `${tab} ${query}`, tab, said: tab, query });
const names = (tabs) => tabs.places.map((p) => p?.tab);

test('a new tab begins where the old one stands and goes its own way', () => {
  const tabs = new ViewTabs();
  tabs.trail.go(place('Network'));
  tabs.trail.go(place('Trace'));
  assert.ok(tabs.open());
  assert.equal(tabs.at, 1);
  assert.ok(!tabs.trail.canTurn(-1), 'nothing before it here');
  tabs.trail.go(place('Scripts'));
  assert.deepEqual(names(tabs), ['Trace', 'Scripts']);
  tabs.go(0);
  assert.equal(tabs.trail.turn(-1).tab, 'Network');
});

test('closing keeps the tab in sight, or takes its neighbour', () => {
  const tabs = new ViewTabs();
  for (const name of ['A', 'B', 'C']) {
    tabs.trail.go(place(name));
    if (name !== 'C') tabs.open();
  }
  tabs.close(0);
  assert.deepEqual([names(tabs), tabs.at], [['B', 'C'], 1]);
  tabs.close(1);
  assert.deepEqual([names(tabs), tabs.at], [['B'], 0]);
  tabs.close(0);
  assert.deepEqual(names(tabs), ['B'], 'the last one stays');
});

test('a tab says its view and what is filtered or open there', () => {
  assert.deepEqual(wordsOf(place('Network', 'host:a')), ['Network', 'host:a']);
  assert.deepEqual(wordsOf({ ...place('Trace', 'x'), said: 'GET /1' }), ['Trace', 'GET /1']);
});
