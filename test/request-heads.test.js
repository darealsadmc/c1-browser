// Which headers belong to which request when the browser answers some itself: a 307 because the page needs client
// hints, an upgrade to https, an entry of its cache that the server only confirmed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { replayer } from '../src/capture.js';
import { RequestHeads } from '../src/request-heads.js';
import { Store } from '../src/store.js';

const PAGE = 'https://t.example/a';
const CRITICAL = { 'Critical-CH': 'Sec-CH-UA-Bitness', 'content-type': 'text/html' };
const MADE = { status: 307, headers: { Location: PAGE } };

test('a page that is asked for twice keeps the headers of both requests', () => {
  const heads = new RequestHeads();
  heads.ask(PAGE, { a: 'page' });
  heads.addSent({ n: '1' });
  heads.addGot(CRITICAL, 200);
  heads.answer(MADE, false);
  heads.ask(PAGE, { a: 'page' });
  heads.addSent({ n: '2' });
  heads.addGot({ last: 'yes' }, 200);
  heads.answer({ status: 200, headers: {} }, true);
  assert.deepEqual(heads.all(), [
    { sent: { n: '1' }, got: { Location: PAGE } },
    { sent: { n: '2' }, got: { last: 'yes' } },
  ]);
});

test('an upgrade to https has no headers from the network, also when those of the next request come first', () => {
  const upgrade = { Location: PAGE, 'Non-Authoritative-Reason': 'HSTS' };
  for (const isEarly of [true, false]) {
    const heads = new RequestHeads();
    const real = () => {
      heads.addSent({ n: '1' });
      heads.addGot({ real: 'yes' }, 200);
    };
    heads.ask('http://t.example/a', { a: 'page' });
    if (isEarly) real();
    heads.answer({ status: 307, headers: upgrade }, false);
    heads.ask(PAGE, { a: 'page' });
    if (!isEarly) real();
    heads.answer({ status: 200, headers: {} }, true);
    assert.deepEqual(heads.all(), [
      { sent: { a: 'page' }, got: upgrade },
      { sent: { n: '1' }, got: { real: 'yes' } },
    ]);
  }
});

test('an entry of the cache that the server confirmed keeps its own headers', () => {
  const heads = new RequestHeads();
  heads.ask(PAGE, {});
  heads.answer({ status: 200, headers: { 'content-type': 'text/x', etag: '1' } }, true);
  heads.addGot({ etag: '1', 'Set-Cookie': 'a=1' }, 304);
  assert.deepEqual(heads.all()[0].got, { 'content-type': 'text/x', etag: '1', 'Set-Cookie': 'a=1' });
  // The page itself asked whether it changed.
  const own = new RequestHeads();
  own.ask(PAGE, {});
  own.answer({ status: 304, headers: {} }, true);
  own.addGot({ etag: '1' }, 304);
  assert.deepEqual(own.all()[0].got, { etag: '1' });
});

function replayerOf(t, rows) {
  const store = Store.temporary();
  t.after(() => store.remove());
  const instance = store.insert('instances', { url: PAGE, started: '1', ended: '2', config: '{}' });
  for (const { headers = {}, body, ...row } of rows) {
    const resp = { resp_headers: JSON.stringify(headers), resp_body: body && store.put(Buffer.from(body)) };
    store.insert('requests', { instance, url: PAGE, method: 'GET', type: 'Document', ...row, ...resp });
  }
  return replayer(store, instance);
}
function replayOf(t, rows) {
  const { serve } = replayerOf(t, rows);
  return (resourceType = 'Document', url = PAGE) => {
    const answer = serve({ request: { method: 'GET', url }, resourceType });
    return answer && [answer.responseCode, Buffer.from(answer.body, 'base64').toString(), answer.responseHeaders];
  };
}
const TYPE = { name: 'content-type', value: 'text/html' };
const REAL = { status: 200, headers: CRITICAL, body: 'page' };

for (const [name, first] of [
  ['a capture', { status: 307, headers: MADE.headers }],
  ['an older capture', { status: 307, headers: CRITICAL }],
  ['a watched session', { status: 200, headers: CRITICAL, error: 'net error 3', body: 'pa' }],
])
  test(`the page behind a restart is served, in ${name}`, (t) => {
    const ask = replayOf(t, [first, REAL, { ...REAL, body: 'second visit' }]);
    assert.deepEqual(ask(), [200, 'page', [TYPE]]);
    assert.equal(ask()[1], 'second visit');
  });

test('what a server sent is served, also when it looks like a restart', (t) => {
  const itself = { status: 307, headers: { location: PAGE, 'set-cookie': 'a=1' } };
  const nowhere = { status: 307, headers: { 'x-a': '1' }, body: 'no location' };
  const upgrade = { status: 307, url: 'http://t.example/a', headers: { Location: PAGE } };
  const ask = replayOf(t, [itself, nowhere, REAL, upgrade]);
  assert.deepEqual(
    [ask(), ask(), ask()].map(([status]) => status),
    [307, 307, 200],
  );
  assert.equal(ask('Document', 'http://t.example/a')[0], 307);
});

test('a script that asks for the page is given all headers', (t) => {
  const [, , headers] = replayOf(t, [REAL])('Fetch');
  assert.deepEqual(
    headers.map((h) => h.name),
    ['Critical-CH', 'content-type'],
  );
});

test('an answer of the cache with the headers of a 304 is named, one that never had a type is not', (t) => {
  const answer = (headers, url = PAGE) => ({ url, status: 200, headers, body: 'x' });
  const full = answer({ 'Content-Type': 'text/html', etag: '1' });
  const other = `${PAGE}/b`;
  const rows = [full, answer({ etag: '1' }), answer({}, other), answer({}, other)];
  assert.deepEqual([...replayerOf(t, rows).short], [PAGE]);
  assert.equal(replayerOf(t, [full, full]).short.size, 0);
});
