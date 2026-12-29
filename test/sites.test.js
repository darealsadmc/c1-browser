// Names of sites, as a person writes them for a list and as an address has them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rightsOf } from '../src/channel.js';
import { openRecording } from '../src/opened.js';
import { covers, siteOf } from '../src/sites.js';
import { desk } from './desk.js';
import { Site } from './shop.js';

test('the last dot of a host gets past no list', () => {
  for (const host of ['shop.example', 'shop.example.', 'a.shop.example.', 'Shop.Example.', 'shop.example.:8080'])
    assert.ok(covers(['shop.example'], host), host);
  assert.ok(covers(['shop.example.'], 'shop.example'), 'a person can write it as well');
  assert.ok(covers(['shop.example:8080'], 'shop.example.:8080'));
  for (const host of ['shop.example.net', 'myshop.example', 'shop.example.:81', ''])
    assert.ok(!covers(['shop.example:8080'], host), host);
  assert.equal(siteOf('https://shop.example.:8080/x'), 'shop.example:8080');
});

test('a site can be written with a dot or a star before it', () => {
  for (const written of ['.bank.example', '*.bank.example', ' bank.example ']) {
    for (const host of ['bank.example', 'www.bank.example']) assert.ok(covers([written], host), `${written} ${host}`);
    assert.ok(!covers([written], 'mybank.example'), written);
  }
  for (const nothing of ['', '.', '*', '*.']) assert.ok(!covers([nothing], 'bank.example'), nothing);
});

test('an agent is kept from a hidden site with a dot at its end', () => {
  const { may } = rightsOf(() => ({ level: 'act', sites: [], hidden: ['shop.example'] }));
  assert.throws(() => may('shop.example.', 'go'), /has hidden/);
  assert.doesNotThrow(() => may('other.example.', 'go'));
});

// The recording of a worker for which nothing says which page it is of.
function workerOf(url) {
  const site = new Site('https://shop.example/');
  const where = { process: 77, stream: 5, realm: 1 };
  site.add('StreamBegin', { type: 'worker' }, { ...where, realm: 0 });
  site.add('RealmBegin', { url }, where);
  site.add('ScriptCompiled', { script: 1, type: 0, url, source: 'inside()', line: 0, column: 0 }, where);
  const stack = [{ script: 1, line: 1, column: 1 }];
  const read = { api: 'WorkerNavigator', name: 'get userAgent', value: 'inside', valueKind: 'string' };
  site.add('ApiCall', { ...read, count: 1, total: 1, stack }, where);
  return site.end();
}
for (const url of ['https://bank.example/w.js', 'https://www.bank.example./w.js', 'blob:https://bank.example/0-1'])
  test(`nothing of a worker of a hidden site is left: ${url}`, (t) => {
    const { store, file } = desk(t);
    const source = file('worker.c1rec', workerOf(url));
    const seen = (hidden) => {
      const { items, scripts, raws } = openRecording(store, source, hidden).session;
      return JSON.stringify([items, scripts, [...raws.values()]]).includes('inside');
    };
    assert.equal(seen(['other.example']), true);
    assert.equal(seen(['bank.example']), false);
  });
