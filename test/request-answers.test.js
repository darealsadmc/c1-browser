// A server's code and a network error are two facts about a request. Wherever C1 tells one of them it tells both, and
// it never puts a word of its own in place of a code. The combinations are those our browser writes, see
// request-answers-browser.test.js.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { routesOf } from '../src/behind.js';
import { Finder } from '../src/finder.js';
import { answerOf, errorOf, resultOf, shortError } from '../src/names.js';
import { NET_ERRORS } from '../src/net-errors.js';
import { Session } from '../src/session.js';
import { slice } from '../src/slice.js';
import { harness } from '../src/verbs.js';
import { pageModule } from './page-files.js';
import { desk } from './desk.js';
import { Site } from './shop.js';

const { filterOf } = await pageModule('filter.js');
const AT = 'https://shop.example';
// path: [code of the answer, number of the error, how it is said in a list, what agents get as `error`]
const ENDS = {
  '/denied': [403, 2, '403 ERR_FAILED', 'net::ERR_FAILED'],
  '/login': [401, 0, '401', undefined],
  '/cut': [200, 354, '200 ERR_CONTENT_LENGTH_MISMATCH', 'net::ERR_CONTENT_LENGTH_MISMATCH'],
  '/moved': [302, 2, '302 ERR_FAILED', 'net::ERR_FAILED'],
  '/broken': [500, 0, '500', undefined],
  '/refused': [0, 102, 'ERR_CONNECTION_REFUSED', 'net::ERR_CONNECTION_REFUSED'],
  '/unknown': [0, 105, 'ERR_NAME_NOT_RESOLVED', 'net::ERR_NAME_NOT_RESOLVED'],
  '/newer': [0, 9999, 'net error -9999', 'net error -9999'],
};
function recorded() {
  const site = new Site();
  const line = site.script('https://shop.example/a.js', 'function ask() {}');
  for (const [path, [status, error]] of Object.entries(ENDS)) site.request(line(1), AT + path, { status, error });
  return site.end();
}
const pathOf = (url) => url.slice(AT.length);

test('lists and the search say the code, and the error beside it', async () => {
  const session = new Session();
  session.feed(recorded());
  session.end();
  const sends = session.items.filter((i) => i.kind === 'send');
  assert.equal(sends.length, Object.keys(ENDS).length);
  for (const item of sends) {
    const [, , said] = ENDS[pathOf(item.url)];
    assert.equal(resultOf(item), said, item.url);
    const [{ rows }] = await new Finder(session).find(pathOf(item.url));
    assert.equal(rows[0].about, `shop.example  ${said}`);
  }
});

test('agents get both as fields of C1, not as text of the page', async (t) => {
  const { dir, store, file, save } = desk(t);
  const { call } = harness(store, { typed: true });
  const id = save([file('a.c1rec', recorded())]);
  const of = (list, path) => list.find((one) => JSON.stringify(one).includes(AT + path));
  for (const where of [{ recording: String(id) }, { id }, { recording: path.join(dir, 'a.c1rec') }]) {
    const { events } = await call('events', { ...where, kind: 'send' });
    for (const [from, [status, , , error]] of Object.entries(ENDS)) {
      const event = of(events, from);
      assert.deepEqual([event.status, event.error], [status || undefined, error], from);
    }
  }
  const { requests } = await call('show', { id });
  for (const [from, [status, , , error]] of Object.entries(ENDS)) {
    const row = of(requests, from);
    assert.deepEqual([row.status ?? 0, row.error ?? undefined], [status, error], from);
    const one = await call('request', { id: row.id });
    assert.deepEqual([one.status ?? 0, one.error ?? undefined], [status, error], from);
  }
});

test('sessions saved before the names of Chromium were known give them too', async (t) => {
  const { store } = desk(t);
  const { call } = harness(store, { typed: true });
  const instance = store.insert('instances', { url: AT, started: new Date().toISOString() });
  const row = { instance, url: `${AT}/old`, method: 'GET', type: 'Fetch', status: 403, error: 'net error -2' };
  const id = store.insert('requests', row);
  assert.equal((await call('request', { id })).error, 'net::ERR_FAILED');
  assert.equal((await call('show', { id: instance })).requests[0].error, 'net::ERR_FAILED');
});

test('in text an event, a slice and a comparison say both', async (t) => {
  const { save, file, call } = desk(t);
  const id = save([file('a.c1rec', recorded())]);
  const { events } = await call('events', { id, kind: 'send' });
  const text = events.map((e) => e.what).join('\n');
  assert.match(text, /\/denied -> 403 net::ERR_FAILED, sent 0 bytes/);
  assert.match(text, /\/refused -> net::ERR_CONNECTION_REFUSED,/);
  assert.match(text, /\/login -> 401, /);
  const items = [
    { id: 1, at: 1, kind: 'send', method: 'GET', url: `${AT}/x`, status: 403, error: 'net error -2', sent: 0 },
  ];
  const source = { zero: 0, site: AT, uploads: new Map(), totals: [], items };
  assert.deepEqual(slice(source, 'requests').rows[0].status, ['403 net::ERR_FAILED']);
  const ends = [{ status: 403, error: 'net error -2' }, { status: 403 }, { error: 'net::ERR_FAILED' }, {}];
  const api = ends.map((end, n) => ({ id: n, kind: 'send', method: 'GET', url: `${AT}/api/x`, ...end }));
  assert.deepEqual(routesOf(api)[0].status, [403, 'ERR_FAILED']);
});

test('what C1 says of an answer has the code first, and no cause that is not recorded', () => {
  const said = (item) => {
    const { code, state, text, full } = answerOf(item);
    return [code, state, text, full];
  };
  assert.deepEqual(said({ status: 403 }), ['403', '4xx', '403', '403 Forbidden']);
  const both = ['403', '4xx', '403 ERR_FAILED', '403 Forbidden · ERR_FAILED'];
  assert.deepEqual(said({ status: 403, error: 'net error -2' }), both);
  assert.deepEqual(said({ status: 403, error: 'net::ERR_FAILED' }), both);
  const unknown = ['ERR_NAME_NOT_RESOLVED', 'error', 'ERR_NAME_NOT_RESOLVED', 'ERR_NAME_NOT_RESOLVED'];
  assert.deepEqual(said({ error: 'net error -105' }), unknown);
  assert.deepEqual(said({ error: 'net::ERR_NAME_NOT_RESOLVED' }), unknown);
  const word = 'corp-not-same-origin'; // Of the debugging interface, which has no number
  assert.deepEqual(said({ status: 200, error: word }), ['200', '2xx', `200 ${word}`, `200 OK · ${word}`]);
  assert.deepEqual(said({ error: word }), [word, 'error', word, word]);
  assert.deepEqual(said({}), ['…', 'pending', '', '']);
  assert.deepEqual(said({ status: null, error: null }), ['…', 'pending', '', '']);
  assert.deepEqual(said({ unfinished: true }), ['—', 'unfinished', 'not ended', 'not ended']);
  assert.deepEqual(said({ status: 200, unfinished: true }).slice(1), ['2xx', '200 not ended', '200 OK · not ended']);
  assert.deepEqual(said({ status: 299 }), ['299', '2xx', '299', '299'], 'a code without a standard name');
  assert.deepEqual(errorOf({ error: 'net error -9999' }), { name: 'net error -9999', told: 'net error -9999', number: -9999 }); // prettier-ignore
  assert.equal(errorOf({ status: 200 }), undefined);
});

test('the filter finds an error by its name, its number and the words of older filters', () => {
  const item = { kind: 'send', method: 'GET', url: `${AT}/x`, status: 403, error: 'net::ERR_ABORTED' };
  for (const query of ['error:ERR_ABORTED', 'error:err_ab', 'error:net::ERR_ABORTED', 'error:cancelled', 'status:403'])
    assert.ok(filterOf(query)(item), query);
  for (const query of ['error:failed', 'error:ERR_FAILED', 'error-is:cancel', 'status:200'])
    assert.ok(!filterOf(query)(item), query);
});

test('the code of a WebSocket that a server refused is read from what Chromium says', () => {
  const refusal = 'Error during WebSocket handshake: Unexpected response code: 403';
  const end = (result, flags, reason) => {
    const site = new Site();
    const add = (kind, fields) => site.add(kind, { task: 5, ...fields }, { process: 4294967295, stream: 1, realm: 0 });
    add('NetworkRequest', { url: 'wss://shop.example/live', process: 7 });
    add('NetworkEnd', { result, total: 0, count: 0, flags, reason: Buffer.from(reason) });
    const session = new Session();
    session.feed(site.end());
    return answerOf(session.items.find((i) => i.kind === 'send')).text;
  };
  assert.equal(end(2, 0, refusal), '403 ERR_FAILED');
  assert.equal(end(2, 0, 'Error in connection establishment: net::ERR_CONNECTION_REFUSED'), 'ERR_FAILED');
  assert.equal(end(0, 1000, refusal), '', 'a server can give any reason when it closes');
});

test('a name of an error that is cut cannot be taken for another one', () => {
  const names = [...NET_ERRORS.values()].map((name) => `ERR_${name}`);
  const short = names.map((name) => shortError(name, 11));
  assert.equal(new Set(short).size, names.length);
  assert.equal(shortError('ERR_FAILED', 11), 'ERR_FAILED');
  assert.equal(shortError('ERR_NAME_NOT_RESOLVED', 11), 'NAME…SOLVED');
  for (const [k, cut] of short.entries()) {
    const [front, back] = cut.split('…');
    const meant = names.filter((name) => name.slice(4).startsWith(front) && name.endsWith(back));
    if (back) assert.deepEqual(meant, [names[k]]);
  }
});
