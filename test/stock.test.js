// What the page knows of its events between two of them: the same as looking through all of them each time.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Passed, Stock } from '../interface/stock.js';

const item = (id, at, more = {}) => ({ id, at, kind: 'take', page: 'P', ...more });

test('the events of a site, in the order in which they came and happened', () => {
  const all = [item(1, 5, { took: 9 }), item(2, 3), undefined, item(4, 7, { page: 'Q' }), item(5, 4, { own: true })];
  const stock = new Stock(all);
  const site = (page) => stock.of(page, (i) => i.page === page);
  const { items, inOrder, start, end, hasWorlds } = site('P');
  assert.deepEqual([items.map((i) => i.id), inOrder.map((i) => i.id)], [[1, 2], [2, 1]]); // prettier-ignore
  assert.deepEqual([start, end, hasWorlds], [3, 14, false]);
  assert.equal(site('P').items, items, 'and not worked out again');
  assert.deepEqual([site('none').items, site('none').start], [[], Infinity]);
  all.push(item(6, 20, { world: 'blocker' }));
  stock.forget();
  assert.deepEqual([site('P').items.length, site('P').end, site('P').hasWorlds], [3, 20, true]);
  assert.equal(site('Q').inOrder, site('Q').items, 'nothing to sort');
});

test('a stop that is over is no open one', () => {
  const all = [item(1, 1, { kind: 'pause' }), item(2, 2, { kind: 'crash' }), item(3, 3)];
  const stock = new Stock(all);
  assert.deepEqual([stock.open('pause'), stock.open('crash')], [[all[0]], [all[1]]]);
  all[0] = { ...all[0], over: true };
  stock.forget();
  assert.deepEqual(stock.open('pause'), []);
});

test('an event is looked at once for each filter, and again only after a change', () => {
  const passed = new Passed();
  let looked = [];
  const late = (than) => (i) => looked.push(i.id) && i.at > than;
  const ids = (list) => list.map((i) => i.id);
  const all = [item(1, 5), item(2, 1), item(3, 9)];
  const first = passed.of(all, 'late', ['names'], late(3));
  assert.deepEqual([ids(first), looked], [[1, 3], [1, 2, 3]]); // prettier-ignore

  looked = [];
  assert.equal(passed.of(all, 'late', ['names'], late(3)), first, 'the same list for the same events');
  assert.deepEqual(ids(passed.of(all.toReversed(), 'late', ['names'], late(3))), [3, 1]);
  assert.deepEqual(looked, [], 'also in another order');

  // One more came, and one is another object because it changed.
  const grown = [all[0], item(2, 7), all[2], item(4, 8)];
  assert.deepEqual(ids(passed.of(grown, 'late', ['names'], late(3))), [1, 2, 3, 4]);
  assert.deepEqual(looked, [2, 4]);

  looked = [];
  passed.of(grown, 'late', ['other names'], late(3));
  assert.deepEqual(looked, [1, 2, 3, 4], 'what the filter asks for has changed');

  looked = [];
  for (const than of [0, 1, 2, 3, 4]) passed.of(grown, `later than ${than}`, [], late(than));
  looked = [];
  passed.of(grown, 'later than 4', [], late(4));
  assert.deepEqual(looked, [], 'the last filters are kept');
  passed.of(grown, 'late', ['other names'], late(3));
  assert.deepEqual(looked, [1, 2, 3, 4], 'older ones are not');
});
