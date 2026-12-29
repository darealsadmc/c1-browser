// Rare places where a / begins a pattern and does not divide. A slip here changes what the laid out code means.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as acorn from 'acorn';
import { layoutOf, textOf } from '../src/code-layout.js';

const meaning = (code) =>
  JSON.stringify(acorn.parse(code, { ecmaVersion: 'latest' }), (key, v) => (/^(start|end)$/.test(key) ? undefined : v));
const same = (code) => assert.equal(meaning(textOf(code, layoutOf(code))), meaning(code));

test('patterns behind brackets, blocks and signs', () => {
  const lines = [
    'if (a) /b/.test(c)',
    '{}\n/b/.exec(a)',
    'x = {} / 2 / g',
    'x = a ? /b/ : c / 2 / g',
    'a = b\n/re/g.c',
  ];
  for (const code of lines) same(code);
});

for (const code of [
  'for (const a of /b/.c);',
  'x = y => {}\n/b/.exec(z)',
  'a\n--> a comment\nb',
  'function* g() { yield\n/b/ }',
]) {
  test(`keeps its meaning: ${JSON.stringify(code)}`, () => same(code));
}
