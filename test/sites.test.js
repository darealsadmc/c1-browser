// Names of sites, as a person writes them for a list and as an address has them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rightsOf } from '../src/channel.js';
import { gapsOf } from '../src/follow.js';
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

// A frame or a worker inside a page of shop.example, with code from eval, a reading and a request of its own.
const FRAME = { frame: 'F2', top: 'FRAME1' };
const BANK = { url: 'https://bank.example/f', path: '0/1', ...FRAME };
function pageWith(...realms) {
  const site = new Site('https://shop.example/');
  const process = 4242;
  realms.forEach((fields, n) => {
    const where = { process, stream: n + 1, realm: 1 };
    site.add('StreamBegin', { type: fields.frame ? 'page' : 'worker' }, { ...where, realm: 0 });
    site.add('RealmBegin', fields, where);
    if (n < realms.length - 1) return;
    site.add(
      'ScriptCompiled',
      { script: 1, type: 1, url: '', source: 'inside()', line: 0, column: 0, stack: [] },
      where,
    );
    const stack = [{ script: 1, line: 1, column: 1 }];
    const read = { api: 'Navigator', name: 'get userAgent', value: 'inside', valueKind: 'string' };
    site.add('ApiCall', { ...read, count: 1, total: 1, stack }, where);
    site.add('RequestStart', { name: 'R.9', url: 'https://cdn.example/inside', stack, ...FRAME }, where);
  });
  return site.end();
}
for (const [name, realms, isShown, left = 0] of [
  ['eval in a hidden frame', [BANK], false],
  [
    'a frame without an address that has the origin of the hidden site',
    [{ ...FRAME, url: 'about:srcdoc', origin: 'https://bank.example' }],
    false,
  ],
  [
    'a frame without an address and origin inside a hidden one',
    [BANK, { url: 'about:srcdoc', origin: 'null', path: '0/1/0', frame: 'F3', top: 'FRAME1' }],
    false,
  ],
  [
    'a worker without an origin that a hidden frame made',
    [BANK, { url: 'blob:null/1', origin: 'null', path: '0/1/w1' }],
    false,
  ],
  [
    'a worker without an origin that a shown frame made',
    [
      { ...BANK, url: 'https://ok.example/' },
      { url: 'blob:null/1', origin: 'null', path: '0/1/w1' },
    ],
    true,
  ],
  ['a worker without an origin of which nothing says who made it', [{ url: 'blob:null/1', origin: 'null' }], false, 1],
  ['a frame of another site', [{ ...BANK, url: 'https://ok.example/' }], true],
])
  // prettier-ignore
  test(`what is hidden and what is not: ${name}`, async (t) => {
    const { call, file, store } = desk(t);
    const source = file('page.c1rec', pageWith(...realms));
    const opened = openRecording(store, source, ['bank.example']);
    const { items, scripts, raws, totals } = opened.session;
    assert.equal(JSON.stringify([items, scripts, [...raws.values()], totals]).includes('inside'), isShown);
    assert.equal(scripts.length, openRecording(store, source).session.scripts.length, 'the numbers stay');
    assert.equal(items.length, openRecording(store, source).session.items.length, 'the numbers stay');
    const said = gapsOf(opened).map((g) => g.detail);
    assert.equal(said.includes('1 frame or worker of an unknown site left out'), left === 1, said.join());
    assert.equal(JSON.stringify(await call('events', { recording: source })).includes('left out'), false);
  });

test('what a hidden frame sent to a shown page is not told there either', (t) => {
  const { store, file } = desk(t);
  const site = new Site('https://shop.example/');
  const where = { process: 4242, stream: 1, realm: 1 };
  site.add('StreamBegin', { type: 'page' }, { ...where, realm: 0 });
  site.add('RealmBegin', BANK, where);
  const said = { api: 'postMessage', edge: 7, value: 'inside', valueKind: 'string', stack: [] };
  site.add('MessageSend', said, where);
  site.add('MessageReceive', { api: 'postMessage', edge: 7, stack: [] });
  const source = file('message.c1rec', site.end());
  const seen = (hidden) => {
    const { items, raws } = openRecording(store, source, hidden).session;
    return items.filter((i, n) => i.kind === 'message' && JSON.stringify([i, raws.get(n + 1)]).includes('inside'))
      .length;
  };
  assert.equal(seen([]), 2);
  assert.equal(seen(['bank.example']), 0);
});
