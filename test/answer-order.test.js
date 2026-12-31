// Which answer of a replay comes next, without a browser. test/replay-answer-order.test.js has the pages.
import assert from 'node:assert/strict';
import test from 'node:test';
import { AnswerOrder } from '../src/answer-order.js';
import { replayer } from '../src/capture.js';
import { Store } from '../src/store.js';

const settled = () => new Promise(setImmediate);
// `rows`: number -> [asked, began, ended]. What may be answered is written down, and is there once `came` says so.
function replay(t, rows, isFree) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = { now: 0 };
  t.mock.method(performance, 'now', () => clock.now);
  const list = Object.entries(rows).map(([id, m]) => ({ id: Number(id), moments: m && JSON.stringify(m) }));
  const order = new AnswerOrder(list, isFree);
  const given = [];
  const refused = [];
  return {
    order,
    given,
    refused,
    ask: (id, name = `n${id}`) => order.turn(id, name || undefined).then((may) => (may ? given : refused).push(id)),
    came: (...ids) => ids.forEach((id) => order.arrived(`n${id}`)),
    async pass(ms) {
      for (let i = 0; i < ms; i += 50) {
        clock.now += 50;
        t.mock.timers.tick(50);
        await settled();
      }
    },
  };
}

test('an answer waits until those before it are there, not only until they were given', async (t) => {
  const { ask, came, given } = replay(t, { 1: [0, 90, 100], 2: [1, 40, 50], 3: [2, 60, 70] });
  for (const id of [1, 2, 3]) ask(id);
  await settled();
  assert.deepEqual(given, [2]);
  came(2);
  await settled();
  assert.deepEqual(given, [2, 3]);
  came(3);
  await settled();
  assert.deepEqual(given, [2, 3, 1]);
});

test('a page does not wait for the scripts that it asks for while it comes in', async (t) => {
  // The page began at 10 and ended at 100. Script 2 was asked for at 20, picture 3 before the page began.
  const { ask, came, given } = replay(t, { 1: [0, 10, 100], 2: [20, 30, 50], 3: [5, 30, 60] });
  ask(1);
  await settled();
  assert.deepEqual(given, []);
  ask(3);
  await settled();
  assert.deepEqual(given, [], 'script 2 came before picture 3 and was asked for before its first bytes');
  ask(2);
  await settled();
  came(2);
  await settled();
  came(3);
  await settled();
  assert.deepEqual(given, [2, 3, 1]);
});

test('what nobody asks for any more is passed over after a second, and told', async (t) => {
  const { order, ask, given, pass } = replay(t, { 1: [0, 10, 20], 2: [0, 20, 30], 3: [0, 30, 40] });
  ask(3);
  await pass(900);
  assert.deepEqual([given, order.missed], [[], 0]);
  await pass(200);
  assert.deepEqual([given, order.missed], [[3], 2]);
  ask(1); // It comes after all, and nobody holds it.
  await settled();
  assert.deepEqual(given, [3, 1]);
});

test('a page that calculates is waited for', async (t) => {
  let free;
  const isFree = () =>
    new Promise((done) => {
      free = done;
    });
  const { order, ask, came, given, pass } = replay(t, { 1: [0, 10, 20], 2: [0, 20, 30] }, isFree);
  ask(2);
  await pass(4000);
  assert.deepEqual(given, []);
  ask(1);
  free();
  await settled();
  came(1);
  await settled();
  assert.deepEqual([given, order.missed], [[1, 2], 0]);
});

test('a large answer has more time than a missing one', async (t) => {
  const { order, ask, came, given, pass } = replay(t, { 1: [0, 10, 20], 2: [0, 20, 30] });
  ask(1);
  ask(2);
  await pass(3000);
  assert.deepEqual(given, [1]);
  came(1);
  await settled();
  assert.deepEqual([given, order.missed], [[1, 2], 0]);
});

test('another run is not held for ever: after five in a row nothing waits', async (t) => {
  const rows = Object.fromEntries(Array.from({ length: 40 }, (_, n) => [n + 1, [n, n + 50, n + 100]]));
  const { ask, came, given, pass } = replay(t, rows);
  const asked = [2, 4, 6, 8, 10, 12, 39];
  for (const id of asked) {
    ask(id);
    await pass(1100);
    came(id);
  }
  assert.deepEqual(given, asked);
  ask(40);
  await settled();
  assert.deepEqual(given, [...asked, 40]);
});

test('a redirect is over when the request goes on under the same name', async (t) => {
  const { ask, came, given } = replay(t, { 1: [0, 10, 10], 2: [11, 20, 30], 3: [0, 30, 40] });
  ask(3);
  ask(1, 'chain');
  await settled();
  ask(2, 'chain');
  await settled();
  assert.deepEqual(given, [1, 2]);
  came('chain');
});

test('requests without moments, or without a name, hold nobody up', async (t) => {
  const { ask, given } = replay(t, { 1: null, 2: [0, 10, 20], 3: [0, 20, 30] });
  ask(1);
  ask(3);
  ask(2, '');
  ask(99);
  await settled();
  assert.deepEqual(
    given.toSorted((a, b) => a - b),
    [1, 2, 3, 99],
  );
});

test('what the page drops while it waits is not answered, and the end lets everybody go', async (t) => {
  const { order, ask, came, given, refused } = replay(t, { 1: [0, 10, 20], 2: [0, 20, 30], 3: [0, 30, 40] });
  ask(2);
  ask(3);
  came(2);
  await settled();
  assert.deepEqual([given, refused], [[], [2]]);
  order.end();
  await settled();
  assert.deepEqual([given, refused], [[], [2, 3]]);
});

test('only the page that is replayed has a say in a recording of several', (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  const rowsOf = (config) => {
    const instance = store.insert('instances', { url: 'https://b.example/', config: JSON.stringify(config) });
    let asked = 0;
    const add = (target, type, url) => {
      const moments = JSON.stringify([(asked += 10), asked + 1, asked + 2]);
      store.insert('requests', { instance, target, type, url, method: 'GET', status: 200, moments });
    };
    add(null, 'Fetch', 'https://lists.example/of-the-browser');
    add('A', 'Document', 'https://a.example/');
    add('B', 'Document', 'https://b.example/');
    add('A', 'Fetch', 'https://a.example/1');
    add('browser', 'Browser', 'https://updates.example/');
    add(null, 'Fetch', 'https://b.example/of-a-worker');
    add('B', 'Fetch', 'https://b.example/2');
    return (page) =>
      replayer(store, instance)
        .ofPage(page)
        .map((r) => new URL(r.url).pathname.slice(1));
  };
  assert.deepEqual(rowsOf({ recorded: true })('https://b.example/#top'), ['', 'of-a-worker', '2']);
  assert.equal(rowsOf({ recorded: true })('https://c.example/').length, 7);
  assert.equal(rowsOf({})('https://b.example/').length, 7);
});
