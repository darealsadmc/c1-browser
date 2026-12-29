// The rows of a filter and the filter field say the same, whichever of them somebody writes in.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { comparisons, KeptFilters, merged, queryOf, rowsOf, wordOf } = await pageModule('filter-rows.js');
const { filterOf } = await pageModule('filter.js');

const row = (field, how, value, more) => ({ field, how, value, isNot: false, isOn: true, ...more });

test('every word of the language is a row, and a row is that word again', () => {
  const words = {
    canvas: row('', 'has', 'canvas'),
    '"two words"': row('', 'has', 'two words'),
    '"host:a.com"': row('', 'has', 'host:a.com'),
    'host:a.com': row('host', 'has', 'a.com'),
    'host:=a.com': row('host', 'is', 'a.com'),
    'fn:"get it"': row('fn', 'has', 'get it'),
    'func:"=go https://a.com/x.js"': row('func', 'is', 'go https://a.com/x.js'),
    'status:4xx': row('status', '=', '4xx'),
    'down:>10k': row('down', '>', '10k'),
    'took:<=200': row('took', '<=', '200'),
    '/a b+/': row('', 'matches', 'a b+'),
    'https://a.com/x': row('', 'has', 'https://a.com/x'),
    '-type:font': row('type', 'has', 'font', { isNot: true }),
    '-"-x"': row('', 'has', '-x', { isNot: true }),
  };
  for (const [word, expected] of Object.entries(words)) {
    assert.deepEqual(rowsOf(word), [expected], word);
    assert.equal(wordOf(expected), word);
  }
  const all = Object.keys(words).join(' ');
  assert.equal(queryOf(rowsOf(all)), all);
});

test('a row that is off stays in its place while the field is written in', () => {
  const rows = [row('host', 'has', 'a'), row('fn', 'has', 'b', { isOn: false }), row('', 'has', 'c')];
  assert.equal(queryOf(rows), 'host:a c');
  assert.equal(merged(rows, 'host:a c'), rows, 'nothing was changed');
  const now = merged(rows, 'host:a c d');
  assert.deepEqual(
    now.map((r) => r.value),
    ['a', 'b', 'c', 'd'],
  );
  assert.deepEqual(
    merged(rows, '').map((r) => r.value),
    ['b'],
  );
});

test('a row without a value filters nothing, and what is typed cannot leave its row', () => {
  assert.equal(queryOf([row('host', 'has', ' '), row('', 'matches', '')]), '');
  assert.equal(wordOf(row('fn', 'has', 'x" -host:"a')), 'fn:"x -host:a"');
  const event = { kind: 'send', url: 'https://a.com/', who: { fn: 'go' } };
  assert.equal(filterOf(wordOf(row('host', 'is', 'a.com')))(event), true);
  assert.equal(filterOf(wordOf(row('host', 'is', 'a.co')))(event), false);
  assert.deepEqual([comparisons('status').includes('>'), comparisons('host').includes('>')], [true, false]);
});

test('a filter is kept under its name with the rows that are off, and what is broken is left out', () => {
  const all = new Map();
  const store = { getItem: (key) => all.get(key) ?? null, setItem: (key, value) => all.set(key, value) };
  const rows = [row('host', 'is', 'a.com'), row('fn', 'has', 'b', { isOn: false })];
  new KeptFilters(store).keep('Fonts', rows);
  const kept = new KeptFilters(store);
  assert.deepEqual([kept.names, kept.rows('Fonts'), kept.rows('toString')], [['Fonts'], rows, null]);
  kept.keep('Fonts');
  assert.deepEqual(new KeptFilters(store).names, []);
  for (const text of ['{', '7', '{"a":[{}]}', '{"a":3}', '{"a":[{"field":"constructor","how":"has","value":"x"}]}']) {
    all.set('c1 filters', text);
    assert.deepEqual(new KeptFilters(store).names, [], text);
  }
});
