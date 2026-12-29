// what_if, test and try_script compare what a page sent. A difference that no field shows must not be called the same,
// and what a field shows must not be told a second time.
import assert from 'node:assert/strict';
import test from 'node:test';
import { judge, outcome } from '../src/experiment.js';
import { sentIn } from '../src/sent-fields.js';
import { Store } from '../src/store.js';

const URL_ = 'https://t.example/a';
const A = `POST ${URL_}#1`;
function visits(t) {
  const store = Store.temporary();
  t.after(() => store.remove());
  return (...requests) => {
    const instance = store.insert('instances', { url: URL_, started: '1', ended: '2', config: '{}' });
    for (const { url = URL_, method = 'POST', headers = {}, body, status = 200 } of requests) {
      const sent = { req_headers: JSON.stringify(headers), req_body: body ? store.put(Buffer.from(body)) : null };
      store.insert('requests', { instance, target: 't', url, method, type: 'Fetch', status, ...sent });
    }
    return sentIn(store, instance);
  };
}
const run = (sent) => ({ sent, asked: new Map(), report: {} });
const seen = (before, after, unsure) => {
  const { changed, added, gone } = outcome(before[0], run(before[1]), run(after), unsure);
  return { changed, added, gone };
};

const BODY = { body: '{"a":"x1","b":"y1"}' };
const NONE = { changed: [], added: [], gone: [] };
for (const [name, was, now, expected] of [
  ['the order of names', [BODY], [{ body: '{"b":"y1","a":"x1"}' }], { changed: [`${A} body(json) (order of names)`] }],
  ['blanks', [BODY], [{ body: '{"a": "x1","b":"y1"}' }], { changed: [`${A} body (bytes)`] }],
  [
    'how a letter was written',
    [{ url: `${URL_}?a=x` }],
    [{ url: `${URL_}?a=%78` }],
    { changed: [`${A} query (bytes)`] },
  ],
  ['one more request', [BODY], [BODY, { method: 'GET', url: `${URL_}/b` }], { added: [`GET ${URL_}/b#1 (request)`] }],
  ['one request less', [BODY, { method: 'GET' }], [BODY], { gone: [`GET ${URL_}#1 (request)`] }],
  [
    'a header of the page',
    [{ headers: { 'X-Sig': '1' } }],
    [{ headers: { 'X-Sig': '2' } }],
    { changed: [`${A} header.x-sig`] },
  ],
  [
    'a field with status in its name',
    [{ body: '{"pay status":"x"}' }],
    [{ body: '{"pay status":"y"}' }],
    { changed: [`${A} body(json).pay status`] },
  ],
  [
    'a field with header in its name',
    [{ body: '{"a header.b":"x"}' }],
    [{ body: '{"a header.b":"y"}' }],
    { changed: [`${A} body(json)["a header.b"]`] },
  ],
  // What a field shows is told once.
  ['a value', [BODY], [{ body: '{"a":"x2","b":"y1"}' }], { changed: [`${A} body(json).a`] }],
  ['a new name', [BODY], [{ body: '{"a":"x1","c":"z","b":"y1"}' }], { added: [`${A} body(json).c`] }],
  ['one more request with a field', [BODY], [BODY, { url: `${URL_}/b?q=1` }], { added: [`POST ${URL_}/b#1 query.q`] }],
])
  // prettier-ignore
  test(`a difference in ${name} is told once and with its name`, (t) => {
    const visit = visits(t);
    const before = [visit(...was), visit(...was)];
    const after = visit(...now);
    assert.deepEqual(seen(before, after), { ...NONE, ...expected });
    assert.equal(judge(before, after, { expect: 'same' }).result, 'fail');
    assert.equal(judge(before, after, { expect: 'changes' }).result, 'pass');
    assert.deepEqual(seen(before, visit(...was)), NONE);
  });

test('what the browser and the server decide is not compared', (t) => {
  const visit = visits(t);
  // What went to a server has more headers than what a replay kept back.
  const wire = { Cookie: 'a', Accept: '*/*', 'Accept-Language': 'de', 'Cache-Control': 'max-age=0', Priority: 'u=1' };
  const before = [visit({ ...BODY, headers: wire }), visit(BODY)];
  const after = visit({ ...BODY, status: 404, headers: { 'User-Agent': 'x', 'sec-ch-ua': 'y' } });
  assert.deepEqual(judge(before, after, { expect: 'same' }).result, 'pass');
  // A recording without headers says nothing about them.
  const bare = [visit(BODY), visit({ ...BODY, headers: { 'X-Sig': '1' } })];
  assert.equal(judge(bare, visit({ ...BODY, headers: { 'X-Sig': '1' } }), { expect: 'same' }).result, 'pass');
});

test('names and hashes are not the text that a claim is about', (t) => {
  const visit = visits(t);
  const before = [visit(BODY), visit(BODY)];
  const after = visit({ body: '{"b":"y1","a":"x1"}' });
  assert.equal(judge(before, after, { expect: 'contains', text: 'sha256' }).result, 'undecided');
  assert.equal(judge(before, after, { expect: 'contains', text: '["b"' }).result, 'undecided');
});

test('bytes that move with a field that moves, or that hang on one not known, are not told', (t) => {
  const visit = visits(t);
  const before = [visit(BODY), visit({ body: '{"a":"x7","b":"y1"}' })];
  const { moves } = outcome(before[0], run(before[1]), run(visit(BODY)));
  assert.deepEqual(moves, [`${A} body(json).a`]);
  const field = `${A} body(json).a`;
  const same = visit(BODY);
  const unsure = [field, `${A} body (bytes)`];
  assert.deepEqual(outcome(same, run(same), run(same), unsure).unsure, [field]);
  assert.equal(judge([same, same], same, { expect: 'same' }, unsure).result, 'undecided');
});
