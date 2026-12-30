// Which columns a table shows, and that it is remembered.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Columns, leastWidth, tracksOf, widthsOf } from '../interface/columns.js';

const COLUMNS = [
  { key: 'name', title: 'Name' },
  { key: 'size', title: 'Size', width: '60px' },
  { key: 'party', title: 'Party', width: '90px', from: 1000 },
  { key: 'worker', title: 'Worker', width: '80px', extra: true },
];
function memory(kept) {
  let now = kept ?? null;
  const setItem = (_, value) => {
    now = value;
  };
  return { getItem: () => now, setItem };
}
const keys = (list) => list.map((c) => c.key).join();
const column = (key) => COLUMNS.find((c) => c.key === key);

test('a column that was switched on stays when it gets narrow, and one switched off stays away', () => {
  const store = memory();
  const columns = new Columns(store);
  assert.equal(keys(columns.shown('t', COLUMNS, 1200)), 'name,size,party');
  assert.equal(keys(columns.shown('t', COLUMNS, 400)), 'name,size');
  assert.equal(columns.isChanged('t'), false);
  columns.toggle('t', column('worker'), false);
  columns.toggle('t', column('party'), false);
  columns.toggle('t', column('size'), true);
  assert.equal(keys(columns.shown('t', COLUMNS, 400)), 'name,party,worker');
  assert.equal(keys(columns.shown('other', COLUMNS, 400)), 'name,size');
  // The next page, and what is copied: also a column there is no room for.
  const later = new Columns(store);
  assert.equal(keys(later.wanted('t', COLUMNS)), 'name,party,worker');
  later.toggle('t', column('worker'), true);
  later.toggle('t', column('size'), false);
  assert.equal(keys(later.wanted('t', COLUMNS)), 'name,size,party');
  later.reset('t');
  assert.equal(keys(new Columns(store).shown('t', COLUMNS, 400)), 'name,size');
});

test('widths are kept within reason, and what cannot be read is as if nothing was chosen', () => {
  const store = memory();
  const columns = new Columns(store);
  columns.resize('t', 'size', 200.4);
  columns.resize('t', 'name', 3);
  const shown = new Columns(store).shown('t', COLUMNS, 400);
  assert.equal(tracksOf(shown), '24px 200px');
  assert.equal(leastWidth(shown), 24 + 200 + 36); // Its columns, the gap and both sides
  columns.resize('t', 'size');
  assert.equal(tracksOf(columns.shown('t', COLUMNS, 400)), '24px 60px');
  for (const kept of ['{', 'null', '[1]', '{"t":null}', '{"t":{"on":[1],"off":"x","width":{"size":"1px"}}}']) {
    assert.equal(tracksOf(new Columns(memory(kept)).shown('t', COLUMNS, 400)), 'minmax(0, 1fr) 60px', kept);
  }
});

test('a table is as wide as its columns take, so that no column is left without room', () => {
  const least = (...widths) => leastWidth(widths.map((width, n) => ({ key: `${n}`, title: '', width })));
  // A track of up to 160 pixels takes them all before one with fr gets anything.
  assert.equal(least('minmax(0, 160px)', '60px'), 24 + 160 + 12 + 60);
  assert.equal(least('minmax(0, 2fr)', undefined), 24 + 180 + 12 + 90);
  assert.equal(least('minmax(140px, 0.9fr)'), 24 + 140);
  for (const widths of [
    ['minmax(0, 2fr)', 'minmax(0, 160px)', '58px'],
    ['minmax(140px, 0.9fr)', 'minmax(0, 1fr)'],
  ]) {
    const columns = widths.map((width, n) => ({ key: `${n}`, title: '', width }));
    for (const [n, width] of widthsOf(columns, leastWidth(columns)).entries())
      assert.ok(width >= 58, `${widths[n]}: ${width}`);
  }
});
