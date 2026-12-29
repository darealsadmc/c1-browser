import assert from 'node:assert/strict';
import test from 'node:test';
import { COMPARED, difference, jsonLines, slice, VIEWS } from '../src/slice.js';

const who = (fn, line) => ({
  script: 1,
  url: 'https://shop.example/a.js',
  fn,
  line,
  column: 1,
  range: [line, line + 5],
});
const read = (id, at, name, value, line, count = 1) => ({ id, at, kind: 'take', how: 'read', name, group: 'Screen and window', value, count, who: who('look', line), stack: [who('look', line)], mark: [1, 1, id] }); // prettier-ignore
const send = (id, at, url, sent, status = 200) => ({ id, at, kind: 'send', method: 'POST', url, sent, received: 10, status, who: who('post', 9), stack: [who('post', 9)], asked: [1, 1, id] }); // prettier-ignore
const source = {
  zero: Date.UTC(2026, 0, 1),
  site: 'https://shop.example/',
  uploads: new Map([[4, 'aa'], [5, 'bb']]), // prettier-ignore
};
const z = source.zero;
source.items = [
  read(1, z + 10, 'Screen.width', '1920', 3, 4),
  read(2, z + 20, 'Navigator.webdriver', 'false', 3),
  read(3, z + 1010, 'Screen.width', '1920', 4),
  send(4, z + 30, 'https://doubleclick.net/x', 100),
  send(5, z + 1020, 'https://doubleclick.net/x', 60, 404),
  send(6, z + 1030, 'https://shop.example/api', 0),
];
source.totals = [
  { name: 'Screen.width', n: 700, at: z },
  { name: 'Screen.width', n: 1, at: z + 1000 },
];

test('every view writes the same bytes whatever the order the events came in', () => {
  const turned = { ...source, items: source.items.toReversed(), totals: source.totals.toReversed() };
  for (const view of Object.keys(VIEWS)) {
    const lines = jsonLines(slice(source, view));
    assert.equal(jsonLines(slice(turned, view)), lines, view);
    const [head, ...rows] = lines.trimEnd().split('\n').map((l) => JSON.parse(l)); // prettier-ignore
    assert.equal(head.rows, rows.length);
    // A reader has to find every number of a row explained, and every text of the page named.
    const { units, written_by_the_page: page } = head;
    for (const row of rows) {
      for (const [k, v] of Object.entries(row)) {
        if (typeof v === 'number') assert.ok(k in units || k === 'events', `${view}: what ${k} counts`);
        if (/example|look|post/.test(JSON.stringify(v))) assert.ok(page.includes(k), `${view}: ${k} is of the page`);
      }
    }
  }
});

test('calls come from the counter of the engine, or from the callers when they are more', () => {
  const { rows } = slice(source, 'apis', { from: 0, to: 1000 });
  assert.deepEqual(
    rows.map((r) => [r.api, r.calls, r.calls_with_caller]),
    [['Navigator.webdriver', 1, 1], ['Screen.width', 700, 4]], // prettier-ignore
  );
});

test('an API that was only counted has a row, and a row says when its number is too small', () => {
  const pid = 7;
  const counted = (name, n, more) => ({ name, group: 'Page', n, at: z + 500, pid, ...more });
  const totals = [...source.totals, counted('Document.querySelector', 1023), counted('Node.append', 5)];
  const rowsOf = (more) => slice({ ...source, totals, ...more }, 'apis').rows;
  const [query] = rowsOf().filter((r) => r.api === 'Document.querySelector');
  assert.deepEqual(query, { api: 'Document.querySelector', category: 'Page', calls: 1023, calls_are: 'exact', calls_with_caller: 0 }); // prettier-ignore
  const least = (more) => rowsOf(more).filter((r) => r.calls_are === 'at least').map((r) => r.api); // prettier-ignore
  const before = least();
  const untold = new Map([[pid, new Set(['Node.append'])]]);
  assert.deepEqual(least({ least: new Map([[pid, 'ended']]), untold }), [...before, 'Node.append'].sort());
  // Records that were lost can be of any API.
  const all = [...before, 'Document.querySelector', 'Node.append'].sort();
  assert.deepEqual(least({ least: new Map([[pid, 'lost']]), untold }), all);
  // The second in which it was called is cut, so nobody knows on which side.
  const cut = slice({ ...source, totals: [counted('Node.append', 5, { since: z + 100 })] }, 'apis', { to: 300 }).rows;
  assert.deepEqual(cut.filter((r) => r.api === 'Node.append').map((r) => [r.calls, r.calls_are]), [[0, 'at least']]); // prettier-ignore
});

test('two stretches of time: what came, what went and what changed', () => {
  const [a, b] = [slice(source, 'hosts', { to: 1000 }), slice(source, 'hosts', { from: 1000 })];
  const { rows, ...head } = difference(a, b);
  assert.deepEqual([head.added, head.gone, head.changed, head.same], [1, 0, 1, 0]);
  assert.deepEqual(rows, [
    { is: 'changed', host: 'doubleclick.net', before: { up: 100, failed: 0 }, after: { up: 60, failed: 1 } },
    { is: 'added', host: 'shop.example', party: 'first', requests: 1, up: 0, down: 10, failed: 0 },
  ]);
  const gone = difference(slice(source, 'apis', { to: 1000 }), slice(source, 'apis', { from: 1000 })).rows;
  assert.deepEqual(gone.map((r) => [r.is, r.api]), [['gone', 'Navigator.webdriver'], ['changed', 'Screen.width']]); // prettier-ignore
  for (const view of COMPARED) assert.equal(difference(slice(source, view), slice(source, view)).rows.length, 0, view);
});

test('requests name the digest of what they sent, and the code that sent it', () => {
  const [ad] = slice(source, 'requests').rows;
  assert.deepEqual([ad.party, ad.requests, ad.status, ad.bodies], ['ads', 2, ['200', '404'], ['aa', 'bb']]);
  assert.deepEqual(ad.by, ['post https://shop.example/a.js:9:1']);
  const stack = slice(source, 'stacks').rows.find((r) => r.requests);
  assert.deepEqual([stack.requests, stack.up, stack.bodies], [3, 160, ['aa', 'bb']]);
});

test('questions without an answer say so', () => {
  assert.throws(() => slice(source, 'toString'), /no view/);
  assert.throws(() => slice(source, 'apis', { from: 5, to: 5 }), /end after it begins/);
  assert.throws(() => difference(slice(source, 'events'), slice(source, 'events')), /can be compared/);
  assert.throws(() => difference(slice(source, 'apis'), slice(source, 'hosts')), /one view/);
});

test('events cannot be compared, and the message says why and what can be', () => {
  const events = { view: 'events', rows: [] };
  assert.throws(() => difference(events, events), /events is a list in time.*These views can be compared: .*apis/s);
  assert.throws(() => difference(events, { view: 'apis', rows: [] }), /not events and apis/);
});
