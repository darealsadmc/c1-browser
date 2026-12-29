// The Diff view: a row that is marked as changed has to show what is different, in the table or in its detail.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Session } from '../src/session.js';
import { pageModule } from './page-files.js';
import { Site } from './shop.js';

const { Runs } = await pageModule('runs.js');

function recorded(act) {
  const site = new Site();
  act(site, site.script('https://cdn.example/a.js', 'function look(){return 1}\nfunction ask(){look()}'));
  return site.end();
}
// The rows that a person sees, and whether the two sides of each, in the table or in the detail, differ.
async function rowsOf(one, other) {
  const session = new Session();
  session.feed(recorded(one));
  session.end();
  const runs = new Runs(session);
  await runs.load({ files: [new File([recorded(other)], 'b.c1rec')] }, () => {});
  const { rows } = await runs.compare({ a: 1, b: 1, isOther: true });
  const plain = (side) => JSON.stringify({ ...side, id: 0, since: 0 });
  return rows.map((row) => {
    const { a, b, more } = runs.detail(row.n);
    const isShown = row.a !== row.b || plain(a) !== plain(b) || more.some(([, x, y]) => String(x) !== String(y));
    return { is: row.is, isShown, unseen: row.unseen, more };
  });
}
const widths = (values) => (site, at) => values.forEach((v) => site.read(at(1), 'Screen', 'get width', v));
const drawn = (words) => (site, at) =>
  words.forEach((value) => site.read(at(1), 'Canvas', 'measureText', 5, { args: [{ value, kind: 'string' }] }));
const sent = (body) => (site, at) => site.request(at(1), 'https://a.example/in', { method: 'POST', body });
const got = (answer) => (site, at) => site.request(at(1), 'https://a.example/in', { answer });

test('another value is shown', async () =>
  assert.deepEqual(await rowsOf(widths([1]), widths([2])), [
    { is: 'changed', isShown: true, unseen: undefined, more: [] },
  ]));

const long = (end) => `${'x'.repeat(5000)}${end}`;
const packed = (last) => Uint8Array.from([1, 200, 0, last]);
const many = (last) => widths([...Array.from({ length: 60 }, (_, i) => i), last]);
for (const [name, one, other, unseen, line] of [
  [
    'a sent body of the same size',
    sent('a=1'),
    sent('a=2'),
    'sent content',
    ['sent content, differs from letter 3', 'a=1', 'a=2'],
  ],
  ['an answer of the same size', got('a=1'), got('a=2'), 'answer', ['answer, differs from letter 3', 'a=1', 'a=2']],
  [
    'the end of a long body',
    sent(long(1)),
    sent(long(2)),
    'sent content',
    ['sent content, differs from letter 5001', `…${'x'.repeat(20)}1`, `…${'x'.repeat(20)}2`],
  ],
  [
    'a body that is no text',
    sent(packed(7)),
    sent(packed(9)),
    'sent content',
    ['sent content, differs from byte 4', '01 c8 00 07', '01 c8 00 09'],
  ],
  [
    'the argument of the second call from one line',
    drawn(['a', 'b']),
    drawn(['a', 'c']),
    'one call',
    ['call 2', '("b") → 5', '("c") → 5'],
  ],
  [
    'how often each value came',
    widths([1, 2, 2]),
    widths([1, 1, 2]),
    'calls of each value',
    ['calls of each value', '1 1, 2 2', '1 2, 2 1'],
  ],
  [
    'another order of the same values',
    widths([1, 1, 2, 1]),
    widths([1, 2, 1, 1]),
    'one call',
    ['call 1', '1  2 times', '1  1 times'],
  ],
  ['one value more behind the first fifty', many(60), many(61), 'value', ['result, from value 61', '60', '61']],
])
  // prettier-ignore
  test(`${name} is shown, and the table names it`, async () => {
    const [row, ...others] = await rowsOf(one, other);
    assert.deepEqual([row.is, row.isShown, row.unseen, others], ['changed', true, unseen, []]);
    if (line) assert.deepEqual(row.more.at(-1), line);
  });

test('the end of a long value is shown from where it is another one', async () => {
  const [{ more, unseen }] = await rowsOf(widths([long(1)]), widths([long(2)]));
  assert.equal(unseen, 'one call');
  assert.deepEqual(more, [['call 1, differs from letter 5001', '1', '2']]);
});

test('a filter leaves the rows of which one side fits, also by a field of the second recording', async () => {
  const kinds = (last) => (site, at) => {
    for (const kind of ['start', last])
      site.request(at(1), 'https://a.example/in', { method: 'POST', body: JSON.stringify({ event: { kind } }) });
    site.read(at(1), 'Screen', 'get width', last.length);
  };
  const session = new Session();
  session.feed(recorded(kinds('move')));
  session.end();
  const second = new Session();
  second.feed(recorded(kinds('ended')));
  const runs = new Runs(session);
  runs.other('b', second);
  const found = async (query) => {
    const { rows, first } = await runs.compare({ a: 1, b: 1, isOther: true, query });
    return [rows.map((r) => `${r.is} ${r.target}`), first.value];
  };
  const all = await found('');
  assert.deepEqual(all[0].toSorted(), ['changed Screen.width', 'changed a.example/in']);
  assert.deepEqual((await found('sent:$.event.kind=ended'))[0], ['changed a.example/in']);
  assert.deepEqual((await found('sent:$.event.kind=start'))[0], []);
  assert.deepEqual(await found('kind:take'), [['changed Screen.width'], 0]);
  assert.deepEqual((await found('party:third'))[0].length, 2);
});
