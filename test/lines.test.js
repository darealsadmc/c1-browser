// Events sorted into lines on one clock, and which of them is at a place.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { clockMarks, eventAt, linesOf, pathsOf } = await pageModule('lines.js');
const who = { url: 'https://a.example/x.js', script: 3 };
const items = [
  { id: 1, kind: 'send', at: 1000, took: 500, url: 'https://b.example/1', pid: 7 },
  { id: 2, kind: 'take', at: 1100, who, pid: 7 },
  { id: 3, kind: 'take', at: 1100.2, who, pid: 7, worker: 'https://a.example/w.js' },
  { id: 4, kind: 'send', at: 1200, took: 20, url: 'https://a.example/2', who, pid: 7 },
];
const names = (way) => linesOf(items.toReversed(), way).map((l) => [l.name, l.items.map((i) => i.id)]);

test('lines stand in the order they began', () => {
  assert.deepEqual(names('script'), [['(no script)', [1]], ['a.example/x.js', [2, 3, 4]]]); // prettier-ignore
  assert.deepEqual(names('host'), [['b.example', [1]], ['a.example', [2, 3, 4]]]); // prettier-ignore
  assert.deepEqual(names('thread').map(([, ids]) => ids), [[1, 2, 4], [3]]); // prettier-ignore
});

test('events at one place are one tick, and a long one is a bar', () => {
  const { send, take } = pathsOf(items, 1000, 2000);
  assert.equal(take.ticks, 'M100 3h1v10h-1z');
  assert.equal(send.bars, 'M0 6h500v4h-500zM200 6h20v4h-20z');
  assert.equal(take.bars, '');
});

test('an event that began here goes before one that was going on', () => {
  assert.equal(eventAt(items, 1101, 2).id, 3);
  assert.equal(eventAt(items, 1150, 2).id, 1, 'the request that was going on');
  assert.equal(eventAt(items, 1900, 2).id, 4, 'nothing there, so the nearest');
});

test('the clock counts from the start of the page in round steps', () => {
  const places = [0, 0.2, 0.4, 0.6, 0.8, 1];
  assert.deepEqual(clockMarks(1000, 2000, 1000, 5), places.map((p) => [p, p])); // prettier-ignore
  const seconds = clockMarks(1500, 1500.4, 1000, 4).map(([, s]) => s);
  assert.deepEqual(seconds, [0.5, 0.5001, 0.5002, 0.5003, 0.5004]);
});
