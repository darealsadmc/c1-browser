// The numbers of the interface: they are the same however a recording is cut, and never more than the engine's own
// total.
import assert from 'node:assert/strict';
import test from 'node:test';
import { callsIn, newCalls, Totals } from '../src/counts.js';
import { EngineItems } from '../src/engine.js';

test('repeats are written the 1st, 2nd, 4th, 8th time, and each stands for the calls since the one before', () => {
  assert.deepEqual([1, 2, 4, 8, 1024].map(newCalls), [1, 1, 2, 4, 512]);
  assert.equal(
    [1, 2, 4, 8].map(newCalls).reduce((a, b) => a + b),
    8,
  );
  assert.equal(newCalls(undefined), undefined);
  const items = [{ count: 3 }, {}, { how: 'kept reading', count: 900 }];
  assert.equal(callsIn(items), 4);
});

test('the total of an API is told once for each thread', () => {
  const totals = new Totals();
  const add = (thread, total, time = 0) => totals.add(thread, 'Screen.width', total, time)?.n;
  assert.deepEqual([add('1:1', 5), add('1:1', 5), add('1:1', 9), add('1:2', 3)], [5, undefined, 4, 3]);
  assert.deepEqual(totals.add('1:1', 'Screen.width', 10, 1234.5), { n: 1, time: 1200 });
});

// One line reads the same value eight times, another line reads it once in between.
const records = [
  { kind: 'RealmBegin', fields: { url: 'https://a.example/', frame: 'F', world: undefined } },
  ...[
    [1, 1, 1],
    [2, 2, 1],
    [3, 1, 9],
    [5, 4, 1],
    [9, 8, 1],
  ].map(([total, count, line]) => ({
    // prettier-ignore
    kind: 'ApiCall',
    fields: {
      api: 'Screen',
      name: 'get width',
      total,
      count,
      value: 1920,
      valueKind: 'number',
      stack: [{ script: 1, line, column: 1 }],
      cause: 0,
    },
  })),
  { kind: 'ApiCall', fields: { api: 'Node', name: 'appendChild', total: 64, cause: 0 } },
].map((r, n) => ({ process: 7, stream: 1, realm: 1, sequence: n + 1, time: (n + 1) * 1e6, ...r }));

const read = (batches) => {
  const left = [...batches];
  const items = new EngineItems(undefined, { feed: () => left.shift(), problems: [], finish: () => [], nextPart() {} });
  return batches.flatMap(() => items.feed());
};

test('every cut gives the same events and the same numbers', () => {
  const seen = (batches) => {
    const all = read(batches);
    const takes = all.filter((i) => i.kind === 'take');
    const exact = {};
    for (const i of all) if (i.kind === 'count') exact[i.name] = (exact[i.name] ?? 0) + i.n;
    return { lines: takes.map((i) => [i.who.line, i.count]), calls: callsIn(takes), exact };
  };
  const whole = seen([records]);
  // The order shows that line 9 came between the others.
  assert.deepEqual(whole.lines, [[1, 1], [1, 1], [9, 1], [1, 2], [1, 4]]); // prettier-ignore
  assert.equal(whole.calls, 9);
  assert.deepEqual(whole.exact, { 'Screen.width': 9, 'Node.appendChild': 64 });
  assert.deepEqual(seen(records.map((r) => [r])), whole);
  assert.deepEqual(seen([records.slice(0, 3), records.slice(3)]), whole);
});
