// A field from inside of requests, as a column: found where the page put it, also when it wrapped it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readField, RequestFields, sayField } from '../src/request-fields.js';
import { Session } from '../src/session.js';
import { Site } from './shop.js';

const sessionOf = (bytes) => {
  const session = new Session();
  session.feed(bytes);
  session.end();
  return session;
};
const HOME = 'https://a.example/';
const packed = Buffer.from(JSON.stringify({ kind: 'inner', deep: { n: 7 } })).toString('base64');
function site() {
  const made = new Site(HOME);
  const at = made.script(`${HOME}a.js`, 'function a(){}');
  const to = `${HOME}event`;
  made.request(null, HOME, { answer: '<p>x</p>', got: 'content-type: text/html\nServer: nginx\n' });
  made.request(at(1), `${to}?id=1&id=2`, { method: 'POST', body: '{"event":{"type":"start","at":[5,6]},"a.b":1}', headers: 'X-Kind: one\ncookie: sid=abc; t=1\n', answer: '{"ok":true}' }); // prettier-ignore
  made.request(at(1), to, { method: 'POST', body: JSON.stringify({ event: { type: 'end' }, d: packed }), answer: '{"ok":false,"more":{"a":1,"b":2}}' }); // prettier-ignore
  made.request(at(1), to, { method: 'POST', body: 'kind=form&n=3' });
  return made.end();
}

test('a field is taken from the address, headers, cookies and both bodies', async () => {
  const session = sessionOf(site());
  const fields = new RequestFields(session);
  const values = async (text) => (await fields.values(session.items, readField(text))).map(([, value]) => value);
  const expected = {
    'query:id': ['1, 2'],
    'header:x-kind': ['one'],
    'cookie:sid': ['abc'],
    'got-header:server': ['nginx'],
    'sent:$.event.type': ['start', 'end'],
    'sent:event.type': ['start', 'end'],
    'sent:$.event.at[1]': ['6'],
    'sent:$["a.b"]': ['1'],
    'sent:$.d (base64).kind': ['inner'],
    'sent:kind': ['form'],
    'got:$.ok': ['true', 'false'],
    // What is no single value is all that it holds.
    'got:$.more': ['{a: 1, b: 2}'],
    'sent:$.nothing': [],
  };
  for (const [text, all] of Object.entries(expected)) assert.deepEqual(await values(text), all, text);
});

test('a request that is over is read once, one that goes on again', async () => {
  let asked = 0;
  const kept = {
    get upload() {
      asked++;
      return Buffer.from('{"n":1}');
    },
  };
  const bodies = new Map([[1, kept], [2, kept]]); // prettier-ignore
  const fields = new RequestFields({ bodies, items: [] });
  const items = [{ id: 1, kind: 'send', url: HOME, took: 5 }, { id: 2, kind: 'send', url: HOME }, { id: 3, kind: 'take' }]; // prettier-ignore
  assert.deepEqual(await fields.values(items, readField('sent:n')), [[1, '1'], [2, '1']]); // prettier-ignore
  const first = asked;
  await fields.values(items, readField('sent:n'));
  assert.equal(asked - first, first / 2);
});

test('only the six parts are fields', () => {
  assert.deepEqual(readField(' sent: $.a b '), { part: 'sent', name: '$.a b' });
  assert.equal(sayField(readField('got-header:Server')), 'got-header:Server');
  for (const wrong of ['', 'sent:', 'body:x', 'constructor:x', '$.a']) assert.equal(readField(wrong), undefined, wrong);
});

test('an empty list and a name without letters are values too', async () => {
  const bodies = new Map([[1, { upload: Buffer.from('{"list":[],"none":{},"":"x"}') }]]);
  const items = [{ id: 1, kind: 'send', url: HOME, took: 5, sentHeaders: [] }];
  const fields = new RequestFields({ bodies, items: [] });
  for (const [name, value] of [
    ['$.list', '[]'],
    ['$.none', '{}'],
    ['$[""]', 'x'],
  ])
    // prettier-ignore
    assert.deepEqual(await fields.values(items, readField(`sent:${name}`)), [[1, value]], name);
});

test('what is empty is told among the members of a list or an object', async () => {
  const bodies = new Map([[1, { upload: Buffer.from('{"a":[1,[],2],"b":{"c":{},"d":3}}') }]]);
  const items = [{ id: 1, kind: 'send', url: HOME, took: 5, sentHeaders: [] }];
  const valueOf = async (name) => new RequestFields({ bodies, items: [] }).values(items, readField(`sent:${name}`));
  assert.deepEqual(await valueOf('$.a'), [[1, '[1, [], 2]']]);
  assert.deepEqual(await valueOf('$.b'), [[1, '{d: 3, c: {}}']]);
  assert.deepEqual(await valueOf('$.none'), []);
});
