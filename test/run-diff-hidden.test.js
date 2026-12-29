// Two runs with one known difference each: `trace_diff` must not count every call as the same.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site, STARTED } from './shop.js';

const text = (value) => [{ value, kind: 'string' }];

async function diffOf(t, one, other) {
  const { call, file } = desk(t);
  const recorded = (act) => {
    const site = new Site();
    act(site, site.script('https://cdn.example/a.js', 'function look(){return 1}\nfunction ask(){look()}\nfunction b(){look()}')); // prettier-ignore
    return site.end();
  };
  const [recording, against] = [file('a.c1rec', recorded(one)), file('b.c1rec', recorded(other))];
  return call('trace_diff', { recording, against });
}
const rowsOf = async (...all) => (await diffOf(...all)).total;
const widths = (values) => (site, at) => values.forEach((v) => site.read(at(1), 'Screen', 'get width', v));
const drawn = (calls) => (site, at) =>
  calls.forEach(([word, wide]) => site.read(at(1), 'Canvas', 'measureText', wide, { args: text(word) }));
const sent = (body) => (site, at) => site.request(at(1), 'https://a.example/in', { method: 'POST', body });
const got = (answer) => (site, at) => site.request(at(1), 'https://a.example/in', { answer });

const asked = (headers) => (site, at) => site.request(at(1), 'https://a.example/in', { headers });
const answered = (got) => (site, at) => site.request(at(1), 'https://a.example/in', { got });
const wrote = (line, wait = 0) => (site, at) => site.wait(wait).cookie(at(1), line); // prettier-ignore

test('two equal runs have no difference, and another value is one', async (t) => {
  assert.equal(await rowsOf(t, widths([1]), widths([1])), 0);
  assert.equal(await rowsOf(t, sent('a=1'), sent('a=1')), 0);
  assert.equal(await rowsOf(t, widths([1, 2, 1]), widths([1, 2, 1])), 0);
  assert.equal(await rowsOf(t, got('a=1'), got('a=1')), 0);
  assert.equal(await rowsOf(t, widths([1]), widths([2])), 1);
  assert.equal(await rowsOf(t, widths([1]), widths(['1'])), 1);
  assert.equal(await rowsOf(t, sent('a=1'), sent('a=10')), 1);
});

for (const [name, one, other] of [
  ['a body with other content and the same size', sent('a=1'), sent('a=2')],
  ['the argument of the second call from one line', drawn([['a', 5], ['b', 5]]), drawn([['a', 5], ['c', 5]])], // prettier-ignore
  ['the end of a long value', widths([`${'x'.repeat(5000)}1`]), widths([`${'x'.repeat(5000)}2`])],
  ['the end of a long argument', drawn([[`${'x'.repeat(5000)}1`, 5]]), drawn([[`${'x'.repeat(5000)}2`, 5]])],
  ['an answer with other content and the same size', got('a=1'), got('a=2')],
  ['a header with a signature', asked('x-signature: 1\n'), asked('x-signature: 2\n')],
  ['a header that came once more', asked('x-a: 1\n'), asked('x-a: 1\nx-a: 1\n')],
  ['the order of the headers', asked('a: 1\nb: 2\n'), asked('b: 2\na: 1\n')],
  ['the case of a header', asked('X-Id: 1\n'), asked('x-id: 1\n')],
  ['a header of the answer', answered('x-kind: a\n'), answered('x-kind: b\n')],
  ['the path of a cookie', wrote('a=1; path=/'), wrote('a=1; path=/x')],
  ['the time a cookie is kept', wrote('a=1; max-age=60'), wrote('a=1; max-age=600')],
  ['the date until a cookie is kept', wrote('a=1; expires=Fri, 01 Jan 2027 00:00:00 GMT'), wrote('a=1; expires=Sat, 01 Jan 2028 00:00:00 GMT')], // prettier-ignore
  ['the order in which one line got its values', widths([1, 2, 1]), widths([1, 1, 2])],
])
  test(`${name}: a difference`, async (t) => {
    assert.notEqual(await rowsOf(t, one, other), 0);
  });

test('a header says which lines only one run has, and what every answer has anew is left out', async (t) => {
  const { items } = await diffOf(t, asked('a: 1\nx-signature: 1\n'), asked('a: 1\nx-signature: 2\n'));
  assert.deepEqual(items[0].differs, [
    { part: 'sent headers', values: { a: '["x-signature: 1"]', b: '["x-signature: 2"]' } },
  ]);
  const dates = await diffOf(t, answered('date: Mon\nx: 1\n'), answered('date: Tue\nx: 1\n'));
  assert.deepEqual([dates.total, dates.left_out], [0, 1]);
  assert.equal(await rowsOf(t, answered('date: Mon\nx: 1\n'), answered('date: Tue\nx: 2\n')), 1);
});

test('a cookie that is kept for as long, written at another time, is the same', async (t) => {
  const until = (ms) => `a=1; path=/; expires=${new Date(STARTED + ms).toUTCString()}`;
  assert.equal(await rowsOf(t, wrote(until(3_600_000)), wrote(until(3_660_000), 60_000)), 0);
  assert.equal(await rowsOf(t, wrote(until(3_600_000)), wrote(until(3_600_000), 600_000)), 1);
});

test('the same call that came through another function is counted beside the differences', async (t) => {
  const through = (line) => (site, at) => site.read([...at(1), ...at(line)], 'Screen', 'get width', 5);
  const diff = await diffOf(t, through(2), through(3));
  assert.deepEqual([diff.total, diff.same_through_other_callers.total], [0, 1]);
  assert.equal((await diffOf(t, through(2), through(2))).same_through_other_callers, undefined);
});

const valuesOf = ({ items }) => items[0].differs.find((d) => d.part === 'value').values;
test('of a loop that differs late the values around that place are shown, with their numbers', async (t) => {
  const eight = [1, 2, 3, 4, 5, 6, 7, 8];
  const late = valuesOf(await diffOf(t, widths(eight), widths([...eight.slice(0, 7), 9])));
  assert.deepEqual(JSON.parse(late.a), { from: 6, first_other: 8, values: ['6', '7', '8'] });
  assert.deepEqual(JSON.parse(late.b), { from: 6, first_other: 8, values: ['6', '7', '9'] });
  const longer = valuesOf(await diffOf(t, widths(eight), widths([...eight, 9])));
  assert.deepEqual([JSON.parse(longer.a).values, JSON.parse(longer.b).values], [['7', '8'], ['7', '8', '9']]); // prettier-ignore
  const early = valuesOf(await diffOf(t, widths(eight), widths([1, 0, ...eight.slice(2)])));
  assert.deepEqual([JSON.parse(early.a)[1], JSON.parse(early.b)[1]], ['2', '0']);
});

test('two long lists of arguments that begin alike are shown from where they part', async (t) => {
  const args = (end) => [...text('x'.repeat(170)), ...text('y'.repeat(170)), ...text(end)];
  const drew = (end) => (site, at) => site.read(at(1), 'Canvas', 'measureText', 5, { args: args(end) });
  const { items } = await diffOf(t, drew('left'), drew('right'));
  const { a, b } = items[0].differs.find((d) => d.part === 'args').values;
  assert.match(a, /^from letter \d+: \.\.\.y*[^y]*left[^y]*$/);
  assert.match(b, /^from letter \d+: \.\.\.y*[^y]*right[^y]*$/);
});
