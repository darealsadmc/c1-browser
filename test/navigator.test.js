// The list of sources of a page, and the slow questions behind it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { scriptRows, scriptsOf } = await pageModule('navigator.js');
const { NowAndThen, sourceRows } = await pageModule('sources-list.js');
const { filesOf } = await pageModule('file-tree.js');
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
const told = (rows) => rows.map((r) => `${' '.repeat(r.depth)}${r.who?.fn ?? r.id} ${r.events}`);

test('scripts stand by their events, copies together, and code without an address says whose it is', () => {
  const scripts = scriptsOf(SOURCES, STACKS);
  assert.deepEqual(told(scriptRows(scripts)), ['2 10', '3 4', '1 2', '5 0']);
  assert.deepEqual(scripts.map((s) => [s.home, s.copies]), [['cdn.example', 1], ['cdn.example', 2], ['shop.example', 1], ['quiet.example', 1]]); // prettier-ignore
  const turned = new Set([scripts[0].key]);
  assert.deepEqual(told(scriptRows(scripts, { turned })), ['2 10', ' gather 9', ' small 1', '3 4', '1 2', '5 0']);
});

test('a text shows what fits and what it is in', () => {
  const find = (text) => told(scriptRows(scriptsOf(SOURCES, STACKS), { find: text }));
  assert.deepEqual(find('GATH'), ['2 10', ' gather 9']);
  assert.deepEqual(find('a.js'), ['1 2']);
  assert.deepEqual(find('quiet'), ['5 0']);
  assert.deepEqual(find('nowhere'), []);
});

test('the list of sources has a line with a number above each part, and no part without anything', () => {
  const hosts = filesOf([{ id: 1, kind: 'send', url: 'https://cdn.example/big.js' }]);
  const all = { pinned: [{ kind: 'host', value: 'ads.example' }], hosts, scripts: scriptsOf(SOURCES, STACKS) };
  const said = (more) => sourceRows({ ...all, ...more }).map((r) => (r.type === 'part' ? `${r.name} ${r.n}` : r.type));
  assert.deepEqual(said(), ['Pinned 1', 'pin', 'Hosts 1', 'host', 'Scripts 4', 'script', 'script', 'script', 'script']); // prettier-ignore
  assert.deepEqual(said({ turned: new Set(['#Scripts']) }), ['Pinned 1', 'pin', 'Hosts 1', 'host', 'Scripts 4']);
  assert.deepEqual(said({ find: 'gather', turned: new Set(['#Scripts']) }), ['Scripts 1', 'script', 'function']);
  assert.deepEqual(said({ pinned: [], find: 'nowhere' }), []);
});

test('what comes from all events is worked out now and then while more of them come', (t) => {
  let now = 5000;
  t.mock.method(performance, 'now', () => now);
  const waits = [];
  const kept = new NowAndThen((ms) => waits.push(ms), 1000);
  let times = 0;
  const of = (place, list) => kept.of(place, [list], (one) => [++times, one.length]);
  const first = [1];
  assert.deepEqual(of('a', first), [1, 1]);
  assert.deepEqual(of('a', first), [1, 1]);
  now += 400;
  assert.deepEqual(of('a', [1, 2]), [1, 1], 'the old one until a second has passed');
  assert.deepEqual(waits, [600]);
  now += 600;
  assert.deepEqual(of('a', [1, 2]), [2, 2]);
  assert.deepEqual(of('b', [1, 2, 3]), [3, 3], 'another page at once');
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
