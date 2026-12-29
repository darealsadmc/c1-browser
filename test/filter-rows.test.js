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
    'func-is:"t https://a.com/"': row('func', 'exactly', 't https://a.com/'),
    'status-is:200': row('', 'has', 'status-is:200'),
    'fn:"get it"': row('fn', 'has', 'get it'),
    'func:"=go https://a.com/x.js"': row('func', 'is', 'go https://a.com/x.js'),
    'status:4xx': row('status', '=', '4xx'),
    'down:>10k': row('down', '>', '10k'),
    'took:<=200': row('took', '<=', '200'),
    '/a b+/': row('', 'matches', 'a b+'),
    'https://a.com/x': row('', 'has', 'https://a.com/x'),
    '-type:font': row('type', 'has', 'font', { isNot: true }),
    '-"-x"': row('', 'has', '-x', { isNot: true }),
    '{"a":1}': row('', 'has', '{"a":1}'),
    '"\\"type\\":1"': row('', 'has', '"type":1'),
    'host:\\=a': row('host', 'has', '=a'),
    'sent:$.a=1': row('', 'inside', 'sent:$.a=1'),
    'sent:"$[\\"a b\\"]=x"': row('', 'inside', 'sent:$["a b"]=x'),
    '"sent:$.a=1"': row('', 'has', 'sent:$.a=1'),
  };
  for (const [word, expected] of Object.entries(words)) {
    assert.deepEqual(rowsOf(word), [expected], word);
    assert.equal(wordOf(expected), word);
  }
  const all = Object.keys(words).join(' ');
  assert.equal(queryOf(rowsOf(all)), all);
});

test('rows of any text are the same rows again, all in one filter', () => {
  let seed = 7;
  const below = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const PARTS = [
    '"',
    '\\',
    '/',
    '=',
    '-',
    ' ',
    ':',
    'a',
    'host:',
    'sent:$.',
    'status:',
    'fn-is:',
    '*',
    '>',
    '(',
    '[',
    'é',
    '\n',
  ];
  const text = () => Array.from({ length: 1 + below(6) }, () => PARTS[below(PARTS.length)]).join('');
  let written = 0;
  for (let n = 0; n < 20_000; n++) {
    const rows = Array.from({ length: 1 + below(3) }, () => {
      const field = ['', 'host', 'fn'][below(3)];
      const hows = comparisons(field);
      return row(field, hows[below(hows.length)], text(), { isNot: below(2) === 1 });
    });
    const usable = rows.filter((r) => wordOf(r));
    const texts = rows.filter((r) => ['has', 'is', 'exactly'].includes(r.how) && r.value.trim());
    assert.deepEqual(texts.filter((r) => !usable.includes(r)), [], 'every text can be written'); // prettier-ignore
    const said = usable.map((r) => (r.how === 'matches' ? r : { ...r, value: r.value.trim() }));
    assert.deepEqual(rowsOf(queryOf(rows)), said, JSON.stringify(rows));
    written += usable.length;
  }
  assert.ok(written > 20_000);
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
  assert.equal(wordOf(row('fn', 'has', 'x" -host:"a')), 'fn:"x\\" -host:\\"a"');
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
  // Written before a field of the requests was a comparison of its own.
  const old = new Map([['c1 filters', JSON.stringify({ a: [row('', 'has', 'sent:$.a=1'), row('', 'has', 'x')] })]]);
  const before = new KeptFilters({ getItem: (key) => old.get(key) ?? null, setItem: () => {} });
  assert.deepEqual(before.rows('a').map((r) => r.how), ['inside', 'has']); // prettier-ignore
  kept.keep('Fonts');
  assert.deepEqual(new KeptFilters(store).names, []);
  for (const text of ['{', '7', '{"a":[{}]}', '{"a":3}', '{"a":[{"field":"constructor","how":"has","value":"x"}]}']) {
    all.set('c1 filter rows', text);
    assert.deepEqual(new KeptFilters(store).names, [], text);
  }
});
