// The files of a page by host and folder.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { fileRows, filesOf } = await pageModule('file-tree.js');
let id = 0;
const send = (url, more) => ({ id: ++id, kind: 'send', url, received: 10, ...more });
const items = [
  send('https://a.example/'),
  send('https://a.example/static/js/app.js'),
  send('https://a.example/static/js/lib/x.js', { status: 404 }),
  send('https://a.example/api/v1/event?n=1'),
  send('https://a.example/api/v1/event?n=2'),
  send('https://b.example/p.png'),
  send('blob:https://a.example/1'),
  { id: ++id, kind: 'take' },
];
const hosts = filesOf(items, [{ id: 7, url: 'https://a.example/static/js/app.js' }]);
const said = (options) => fileRows(hosts, options).map((r) => `${' '.repeat(r.depth)}${r.name}`);

test('hosts and folders are closed, and folders with one folder are one row', () => {
  assert.deepEqual(said(), ['a.example', 'b.example']);
  const turned = new Set(['a.example/', 'a.example/static/js/']);
  assert.deepEqual(said({ turned }), ['a.example', ' api/v1/', ' static/js/', '  lib/', '  app.js', ' /', 'b.example']); // prettier-ignore
  const counted = fileRows(hosts, { turned }).map((r) => r.n);
  assert.deepEqual(counted, [5, 2, 2, 1, 1, 1, 1], 'requests, also of a file that was asked for twice');
});

test('a file has all its requests, its script and its size', () => {
  const [, , event] = fileRows(hosts, { turned: new Set(['a.example/', 'a.example/api/v1/']) });
  assert.deepEqual([event.name, event.n, event.size], ['event', 2, 20]);
  const all = fileRows(hosts, { find: '.js' });
  assert.deepEqual(all.filter((r) => r.type === 'file').map((r) => [r.name, r.script, r.isBad]), [['x.js', undefined, true], ['app.js', 7, false]]); // prettier-ignore
});

test('a search opens what the files are in', () => {
  assert.deepEqual(said({ find: 'LIB' }), ['a.example', ' static/js/', '  lib/', '   x.js']);
  assert.deepEqual(said({ find: 'nothing' }), []);
  assert.deepEqual(said({ find: 'B.EX' }), ['b.example'], 'a host that fits itself stays closed');
});
