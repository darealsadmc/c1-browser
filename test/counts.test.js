// The numbers of the interface: they are the same however a recording is cut, and never more than the engine's own
// total.
import assert from 'node:assert/strict';
import test from 'node:test';
import { allCallsIn, callsIn, newCalls, Totals } from '../src/counts.js';
import { EngineItems } from '../src/engine.js';
import { sensorsOf } from '../src/overview.js';
import { Session } from '../src/session.js';
import { slice } from '../src/slice.js';
import { Recording } from './write-recording.js';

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

// What the engine writes for a line that reads a value 100 times and is read back 1.5 s later 30 times more.
const varint = (n) => (n < 128 ? [n] : [(n & 127) | 128, ...varint(Math.floor(n / 128))]);
const packed = (...pairs) => Buffer.from(pairs.flat().flatMap(varint));
const FRAME = '1'.repeat(32);
function page({ flags = 1, counting = 0, lastCounts = true, end = true, api = ['Screen', 'get width'] } = {}) {
  const r = new Recording();
  let sequence = 0;
  const add = (kind, fields, more) => {
    r.add(kind, fields, more);
    return sequence++;
  };
  r.add('PartBegin', { value: Date.UTC(2026, 0, 1) }, { process: 0, stream: 0, at: 0 });
  add('StreamBegin', { version: 1, type: 'page', result: 1, flags }, { at: 1, realm: 0 });
  add('RealmBegin', { url: 'https://a.example/', frame: FRAME, top: FRAME }, { at: 1 });
  add('ScriptSeen', { script: 1, url: 'https://a.example/a.js' }, { at: 1 });
  const what = { api: api[0], name: api[1], stack: [{ script: 1, line: 3, column: 1 }] };
  const read = (total, before, at) =>
    add('ApiCall', { ...what, total, count: total, before: before || undefined, value: 1920 }, { at });
  let last;
  for (let n = 1; n <= 64; n *= 2) last = read(n, n === 1 ? 0 : n / 2, 10 + n / 64);
  if (flags) add('Counts', { offset: 1e9, total: packed([last, 100]), count: packed([last, 100]) }, { at: 1010 });
  last = read(128, 100, 2500);
  if (flags && lastCounts) {
    add('Counts', { offset: 1e9, total: packed([last, 130]), count: packed([last, 130]) }, { at: 3500 });
  }
  if (end) r.add('RingEnd', { count: 0, result: 1, total: counting }, { stream: 0, realm: 0, at: 4000 });
  return r;
}
function seen(recording) {
  const session = new Session();
  session.feed(recording.bytes);
  const items = session.items;
  const zero = Date.UTC(2026, 0, 1);
  const source = { items, totals: session.totals, least: session.least, uploads: new Map(), zero, site: '' };
  const row = (stretch) => {
    const [r] = slice(source, 'apis', stretch).rows;
    return r && [r.calls, r.calls_are, r.calls_with_caller];
  };
  return { session, items, row };
}

test('last numbers make the counters exact, also for the line that called', () => {
  const { items, row } = seen(page());
  assert.deepEqual(row(), [130, 'exact', 130]);
  assert.equal(callsIn(items), 64 + 28, 'an event alone stands for the calls until it was written');
  assert.equal(allCallsIn(items), 130);
  assert.equal(items.filter((i) => i.kind === 'take').length, 8, 'last numbers are no events');
});

test('the map of sensors counts with the last numbers too', () => {
  const { session } = seen(page({ api: ['MouseEvent', 'get clientX'] }));
  const [{ sensors }] = sensorsOf({ pages: [], items: session.items }).pages;
  const [read] = sensors[0].reads;
  assert.deepEqual([read.field, read.at_least], ['MouseEvent.clientX', 130]);
  assert.match(JSON.stringify(read.by), /\(130\)/);
});

test('a stretch of time that cuts a second only says at least', () => {
  const { row } = seen(page());
  assert.deepEqual(row({ to: 1500 }), [100, 'exact', 100]);
  assert.deepEqual(row({ from: 1500 }), [30, 'exact', 30]);
  // The second that ends at 1010 is not over.
  assert.deepEqual(row({ to: 500 }), [64, 'at least', 64]);
});

test('numbers that were not written any more stay least numbers', () => {
  // The process ended after the 128th call and before it could say 130.
  assert.deepEqual(seen(page({ lastCounts: false, counting: 1 })).row(), [128, 'at least', 128]);
  assert.deepEqual(
    seen(page({ flags: 0 }))
      .row()
      .slice(0, 2),
    [128, 'at least'],
  );
  // One more call after the 1st would have been written at once, so this API is known to the end.
  const once = page({ lastCounts: false, counting: 1, end: false });
  once.add('ApiCall', { api: 'Screen', name: 'get height', total: 1, count: 1, value: 1080, stack: [{ script: 1, line: 4, column: 1 }] }, { at: 3000 }); // prettier-ignore
  once.add('RingEnd', { count: 0, result: 1, total: 1 }, { stream: 0, realm: 0, at: 4000 });
  assert.deepEqual([...seen(once).session.untold.get(7)], ['Screen.width']);
  const { session } = seen(page({ flags: 0 }));
  assert.deepEqual([...session.least], [[7, 'old']]);
  assert.deepEqual([...seen(page()).session.least], []);
});

test('last numbers are the same however the recording is cut', () => {
  const bytes = page().bytes;
  const whole = seen(page());
  for (const size of [7, 100, 333]) {
    const session = new Session();
    for (let i = 0; i < bytes.length; i += size) session.feed(bytes.subarray(i, i + size));
    const sum = (list) => list.reduce((n, t) => n + t.n, 0);
    assert.equal(sum(session.totals), sum(whole.session.totals));
    assert.equal(allCallsIn(session.items), 130);
  }
});
