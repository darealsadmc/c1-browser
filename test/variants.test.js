// The same code compiled again with other names, numbers and keys.
import assert from 'node:assert/strict';
import test from 'node:test';
import { KIND } from '../src/tokens.js';
import { differences, Variants } from '../src/variants.js';

const code = (name, n, key) => `(function(){var ${name}=${n};return ${name}*2+load("${key}",${name})/1})()`;
const script = (id, source, page = 'p') => ({ id, source, page });

test('texts that differ in names, numbers and texts are one family, other code is not', () => {
  const variants = new Variants();
  const long = 'x'.repeat(5000);
  const list = [
    script(1, code('_a1', 1, 'k1')),
    script(2, code('_b22', 700, 'k2')),
    script(3, code('_a1', 1, 'k1')),
    script(4, code('_a1', 1, 'k1').replace('*2', '/2')), // Another sign: other code
    script(5, `run("${long}",1)`),
    script(6, `run("${long}",22)`),
    script(7, `run("${'y'.repeat(5000)}",1)`), // The same few tokens around something else
    script(8, 'module'),
    script(9, 'import1'),
    script(10, code('_a1', 1, 'k1'), 'another page'),
    { id: 11, page: 'p' }, // Without a text
  ];
  assert.deepEqual(
    list.map((s) => variants.of(s).family),
    [1, 1, 1, 4, 5, 5, 7, 8, 9, 10, 11],
  );
  assert.deepEqual(
    list.slice(0, 3).map((s) => variants.of(s).text),
    [1, 2, 1],
  );
});

test('what differs is told once for each name, with its uses and its place', () => {
  const texts = [code('_a1', 1, 'k1'), code('_b22', 700, 'k2'), code('_a1', 1, 'k1')];
  const { rows, total, tokens } = differences(texts);
  assert.deepEqual([total, tokens], [3, 5]);
  assert.deepEqual(rows, [
    { kind: KIND.name, at: texts[0].indexOf('_a1'), uses: 3, values: ['_a1', '_b22', '_a1'] },
    { kind: KIND.number, at: texts[0].indexOf('=1') + 1, uses: 1, values: ['1', '700', '1'] },
    { kind: KIND.string, at: texts[0].indexOf('"k1'), uses: 1, values: ['"k1"', '"k2"', '"k1"'] },
  ]);
});

test('a long text is shown where it begins to differ', () => {
  const texts = ['A', 'B'].map((v) => `f("${'-'.repeat(3000)}${v}${'+'.repeat(3000)}")`);
  const [row] = differences(texts).rows;
  assert.equal(row.at, texts[0].indexOf('A'));
  assert.match(row.values[0], /^…-+A\++…$/);
  assert.match(row.values[1], /^…-+B\++…$/);
});
