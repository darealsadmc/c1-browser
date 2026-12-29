// The code of a page as a tree, and the slow questions behind it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { codeRows, codeTree } = await pageModule('navigator.js');
const { Latest } = await pageModule('latest.js');

const SOURCES = [
  { id: 1, url: 'https://shop.example/a.js', size: 100, party: 'first', family: 1 },
  { id: 2, url: 'https://cdn.example/big.js', size: 9000, family: 2 },
  { id: 3, url: '', size: 40, family: 3, maker: { url: 'https://cdn.example/big.js' } },
  { id: 4, url: '', size: 41, family: 3, maker: { url: 'https://cdn.example/big.js' } },
  { id: 5, url: 'https://quiet.example/x.js', size: 10, family: 5 },
];
const fn = (script, name, steps, line) => ({ key: `${script}:${name}`, who: { script, fn: name, line, column: 1 }, steps }); // prettier-ignore
const STACKS = {
  functions: [fn(1, 'look', 2, 1), fn(2, 'small', 1, 5), fn(2, 'gather', 9, 7), fn(4, 'made', 3, 1)],
  scripts: [[1, 2], [2, 10], [3, 1], [4, 3]], // prettier-ignore
};
const told = (rows) => rows.map((r) => `${' '.repeat(r.depth)}${r.title ?? r.who?.fn ?? r.id} ${r.events ?? '-'}`);

test('scripts stand under their host, copies together, and code without an address under its maker', () => {
  const tree = codeTree(SOURCES, STACKS);
  assert.deepEqual(told(codeRows(tree)), [
    'cdn.example -',
    ' 2 10',
    ' 3 4',
    'shop.example -',
    ' 1 2',
    'quiet.example -',
    ' 5 0', // prettier-ignore
  ]);
  const turned = new Set([tree[0].scripts[0].key, tree[2].key]);
  assert.deepEqual(told(codeRows(tree, { turned })), [
    'cdn.example -',
    ' 2 10',
    '  gather 9',
    '  small 1',
    ' 3 4',
    'shop.example -',
    ' 1 2',
    'quiet.example -', // prettier-ignore
  ]);
});

test('a text shows what fits and what it is in', () => {
  const tree = codeTree(SOURCES, STACKS);
  assert.deepEqual(told(codeRows(tree, { find: 'GATH' })), ['cdn.example -', ' 2 10', '  gather 9']);
  assert.deepEqual(told(codeRows(tree, { find: 'a.js' })), ['shop.example -', ' 1 2']);
  assert.deepEqual(told(codeRows(tree, { find: 'quiet' })), ['quiet.example -', ' 5 0']);
  assert.deepEqual(codeRows(tree, { find: 'nowhere' }), []);
});

test('a slow question is asked once, and its old answer stays until the new one is there', async () => {
  const open = [];
  const waits = [];
  const ask = (question) => new Promise((answer) => open.push([question.of, answer]));
  const latest = new Latest(ask, (ms) => waits.push(ms), 1000);
  const settle = () => new Promise((done) => setImmediate(done));
  latest.want({ of: 'a' }, 1);
  latest.want({ of: 'a' }, 1);
  assert.equal(open.length, 1);
  open[0][1]('first');
  await settle();
  assert.equal(latest.data, 'first');
  latest.want({ of: 'a' }, 1); // Known
  latest.want({ of: 'a' }, 2); // More was recorded, but not long ago
  assert.equal(open.length, 1);
  assert.ok(waits.at(-1) > 500);
  latest.want({ of: 'b' }, 2);
  latest.want({ of: 'c' }, 2);
  assert.equal(latest.data, 'first');
  open[1][1]('too late');
  open[2][1]('third');
  await settle();
  assert.equal(latest.data, 'third');
});
