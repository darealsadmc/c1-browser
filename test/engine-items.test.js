import test from 'node:test';
import assert from 'node:assert/strict';
import { EngineItems, groupOf, parseCookie, show } from '../src/engine.js';

test('a cookie string is read the way a browser reads it', () => {
  assert.deepEqual(parseCookie(' sid = a=b ; Path=/x; Domain=.t.example; Secure'), {
    name: 'sid',
    value: 'a=b',
    size: 3,
    domain: '.t.example',
    path: '/x',
    rules: { path: '/x', domain: '.t.example', secure: '' },
    removes: false,
  });
  assert.equal(parseCookie('noname').name, '');
  assert.equal(parseCookie('noname').size, 6);
  assert.ok(parseCookie('a=; max-age=0').removes);
  assert.ok(parseCookie('a=; expires=Thu, 01 Jan 1970 00:00:00 GMT').removes);
  assert.ok(
    !parseCookie('a=1; max-age=60; expires=Thu, 01 Jan 1970 00:00:00 GMT').removes,
    'max-age wins over expires',
  );
  assert.ok(!parseCookie('a=1; expires=nonsense').removes);
});

test('API reads land in the right group and are shown as short text', () => {
  const groups = {
    'Navigator.userAgent': 'Browser and device',
    'Navigator.connection': 'Network address',
    'Window.localStorage': 'Storage',
    'Window.innerWidth': 'Screen and window',
    'Document.cookie': 'Storage',
    'Document.hidden': 'Page state',
    'HTMLCanvasElement.toDataURL': 'Canvas',
    OfflineAudioContext: 'Audio',
    'PointerEvent.pressure': 'Movement and input',
    'Performance.now': 'Timing',
    'StorageManager.estimate': 'Storage',
    'HTMLElement.offsetWidth': 'Element sizes',
  };
  for (const [api, group] of Object.entries(groups)) assert.equal(groupOf(api), group, api);
  assert.equal(show(1, 'boolean'), 'true');
  assert.equal(show('x'), '"x"');
  assert.equal(show(Buffer.alloc(0), 'object Foo'), 'object Foo');
  assert.equal(show(Buffer.from([1, 255]), 'object Uint8Array'), 'object Uint8Array 01ff');
  assert.match(show('y'.repeat(500)), /\(500 characters\)$/);
});

test('one record that makes no sense is reported and the others still come through', () => {
  const at = { process: 7, stream: 1, realm: 1, time: 5e6 };
  const good = (n) => ({
    ...at,
    sequence: n,
    kind: 'RequestStart',
    fields: { name: `7.${n}`, url: 'https://a.example/', stack: [] },
  });
  const items = new EngineItems(undefined, {
    problems: [],
    feed: () => [good(1), { ...at, sequence: 2, kind: 'ApiCall', fields: null }, good(3)],
  });
  assert.deepEqual(
    items.feed(Buffer.alloc(0)).map((i) => i.request),
    ['7.1', '7.3'],
  );
  assert.equal(items.problems.length, 1);
  assert.match(items.problems[0], /^ApiCall 7:1:2 was not understood: /);
});

test('a verdict finds the write it belongs to, and a write without one is not lost', () => {
  const page = (n, value) => ({
    process: 7,
    stream: 1,
    realm: 1,
    time: n * 1e6,
    sequence: n,
    kind: 'CookieWrite',
    fields: { api: 'document.cookie', value, count: 0, stack: [] },
  });
  const verdict = (fields, process = 7) => ({
    process,
    stream: 0,
    realm: 0,
    time: 9e6,
    sequence: 0,
    kind: 'CookieOutcome',
    fields: { url: 'https://a.example/', ...fields },
  });
  let next = [];
  const items = new EngineItems(undefined, { problems: [], feed: () => next }),
    feed = (...r) => {
      next = r;
      return items.feed(Buffer.alloc(0));
    };
  assert.deepEqual(
    feed(page(1, 'a=1'), page(2, 'a=2'), page(3, 'b=1')),
    [],
    'nothing is said before the verdict is in',
  );
  const [two] = feed(
    verdict({ name: 'a', value: '2', result: 0, reason: 'EXCLUDE_OVERWRITE_HTTP_ONLY, DO_NOT_WARN, ' }),
  );
  assert.deepEqual(
    [two.mark[2], two.stored, two.because],
    [2, false, 'the server has an HttpOnly cookie of that name'],
  );
  assert.deepEqual(
    feed(verdict({ name: 'a', value: '1', result: 1, reason: 'INCLUDE' }, 8)),
    [],
    'another process is another page',
  );
  assert.equal(feed(verdict({ name: 'a', value: '1', result: 1, reason: 'INCLUDE' }))[0].stored, true);
  const [server] = feed(
    verdict({
      source: 's=1; Domain=.b.example',
      result: 0,
      reason: 'EXCLUDE_INVALID_DOMAIN, EXCLUDE_NEW_RULE',
      request: 'R1',
    }),
  );
  assert.deepEqual([server.by, server.name, server.domain], ['server', 's', '.b.example']);
  assert.match(server.because, /for that domain; the browser's rule NEW_RULE/);
  const [left] = items.rest();
  assert.deepEqual([left.name, left.stored, left.refused], ['b', false, undefined]);
  assert.deepEqual(items.problems, []);
});

test('a cookie whose request is not told goes to the answer that set it, or its writer is not known', () => {
  const record = (kind, ms, fields, process = 0) => ({
    process,
    stream: 0,
    realm: 0,
    time: ms * 1e6,
    sequence: ms,
    kind,
    fields,
  });
  const answer = (task, ms, url, headers) => [
    record('NetworkRequest', ms, { task, url }),
    record('NetworkResponse', ms + 1, { task, result: 200, headers }),
  ];
  const outcome = (ms, name, url, more) =>
    record('CookieOutcome', ms, { name, value: '1', url, result: 1, ...more }, 7);
  let next = [];
  const items = new EngineItems(undefined, { problems: [], feed: () => next });
  const feed = (...r) => {
    next = r;
    return items.feed(Buffer.alloc(0));
  };
  const [page, frame] = ['https://a.example/', 'https://a.example/frame'];
  const cookie = 'content-type: text/html\nSet-Cookie: seen=1; Path=/';
  feed(
    ...answer(1, 10, page, cookie),
    ...answer(2, 20, frame, 'Set-Cookie: inner=1'),
    ...answer(3, 5000, page, cookie),
  );
  assert.deepEqual(feed(outcome(5010, 'seen', page), outcome(5011, 'seen', page)), [], 'a script may have written it');
  assert.deepEqual(feed(outcome(5020, 'inner', frame), outcome(5030, 'other', page)), []);
  feed(outcome(5040, 'hidden', page, { flags: 2 }));
  const told = items.rest().map((i) => [i.name, i.by, i.answer, i.unsure]);
  assert.deepEqual(told, [
    ['seen', 'server', '3:0', undefined],
    ['inner', 'server', '2:0', undefined],
    ['other', 'server', undefined, 'writer'],
    ['hidden', 'server', undefined, 'request'],
  ]);
  assert.deepEqual(items.problems, []);
});

test('a cookie with the number of its request goes to that request, whatever else fits better', () => {
  const record = (kind, ms, fields, process = 0) => ({
    process,
    stream: 0,
    realm: 0,
    time: ms * 1e6,
    sequence: ms,
    kind,
    fields,
  });
  const url = 'https://a.example/';
  const answer = (task, ms) => [
    record('NetworkRequest', ms, { task, url }),
    record('NetworkResponse', ms + 1, { task, result: 200, headers: 'Set-Cookie: id=1' }),
  ];
  const outcome = (ms, task, process = 7) =>
    record('CookieOutcome', ms, { name: 'id', value: '1', url, result: 1, task }, process);
  let next = [];
  const items = new EngineItems(undefined, { problems: [], feed: () => next });
  const feed = (...r) => {
    next = r;
    return items.feed(Buffer.alloc(0));
  };
  const write = { api: 'document.cookie', value: 'id=1', count: 0, stack: [] };
  feed(
    { ...record('CookieWrite', 5, write, 7), stream: 1, realm: 1 },
    ...answer(1, 10),
    ...answer(1, 20), // The server sent it back to the same address
    ...answer(2, 30),
  );
  feed(outcome(31, 1), outcome(12, 1), outcome(32, 2), outcome(32, 2, 8), outcome(33, 9));
  const told = items.rest().map((i) => [i.by ?? 'script', i.answer, i.unsure, i.count]);
  assert.deepEqual(told, [
    ['server', '1:1', undefined, 1],
    ['server', '1:0', undefined, 1],
    ['server', '2:0', undefined, 1], // Told to two pages, and only one cookie
    ['server', undefined, 'request', 1],
    ['script', undefined, undefined, 1],
  ]);
  assert.deepEqual(items.problems, []);
});
test('a window of the browser in a process that is recorded says nothing, and the page beside it does', () => {
  const record = (realm, kind, fields, sequence) => ({
    process: 7,
    stream: 1,
    realm,
    time: 5e6,
    sequence,
    kind,
    fields,
  });
  const script = (id, source) => ({ script: id, type: 0, line: 0, column: 0, stack: [], source });
  const windows = ['chrome://c1/#Agents', 'chrome-untrusted://x/', 'https://a.example/', 'about:blank'];
  const records = windows.flatMap((url, n) => [
    record(n + 1, 'RealmBegin', { url, frame: `F${n}`, top: `F${n}` }, n * 3 + 1),
    record(n + 1, 'ScriptCompiled', script(n + 1, `code of ${url}`), n * 3 + 2),
    record(n + 1, 'RequestStart', { name: `7.${n}`, url: 'https://a.example/', stack: [] }, n * 3 + 3),
  ]);
  const scripts = [];
  const items = new EngineItems((script) => scripts.push(script.source) - 1, { problems: [], feed: () => records });
  assert.deepEqual(
    items.feed(Buffer.alloc(0)).map((i) => i.request),
    ['7.2', '7.3'],
  );
  assert.deepEqual(scripts, ['code of https://a.example/', 'code of about:blank']);
});
