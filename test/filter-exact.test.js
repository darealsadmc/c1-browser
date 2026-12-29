// What a click in a chart, a filter row and a column of requests leave, against what they say.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readField, RequestFields, shownValue } from '../src/request-fields.js';
import { Session } from '../src/session.js';
import { pageModule } from './page-files.js';
import { Site } from './shop.js';

const { filterOf, only } = await pageModule('filter.js');
const { ANY, queryOf } = await pageModule('filter-rows.js');
const HOME = 'https://a.example/';

const left = (query, urls) =>
  urls.filter((url) => filterOf(query)({ kind: 'send', url, method: 'GET', at: 0 })).map((url) => new URL(url).host);

async function column(field, requests) {
  const site = new Site(HOME);
  const at = site.script(`${HOME}a.js`, 'function a(){}');
  for (const request of requests) site.request(at(1), `${HOME}e`, { method: 'POST', ...request });
  const session = new Session();
  session.feed(site.end());
  session.end();
  return (await new RequestFields(session).values(session.items, readField(field))).map(([, value]) => value);
}

test('a click on a host leaves that host, and a field its values', async () => {
  assert.deepEqual(left(only('host', 'a.com'), ['https://a.com/', 'https://b.net/']), ['a.com']);
  assert.deepEqual(await column('sent:$.t', [{ body: '{"t":"x"}' }, { body: '{"t":"y"}' }]), ['x', 'y']);
});

test('a click on a host leaves no other host', () => {
  const urls = ['https://a.com/', 'https://xa.com/', 'https://a.com.other.net/', 'https://cdn.a.com/'];
  assert.deepEqual(left(only('host', 'a.com'), urls), ['a.com']);
});

test('a row with a quote in its text finds that text', () => {
  const query = queryOf([{ field: ANY, how: 'has', value: '"type":1', isNot: false, isOn: true }]);
  assert.deepEqual(left(query, ['https://a.com/?q={"type":1}'.replaceAll('%22', '"')]), ['a.com']);
});

test('values that differ after 500 letters are not shown as equal', async () => {
  const [a, b] = await column('sent:$.t', ['x', 'y'].map((end) => ({ body: JSON.stringify({ t: 'k'.repeat(600) + end }) }))); // prettier-ignore
  assert.notEqual(a, b);
});

test('a header that came twice is shown with both values', async () => {
  const [value] = await column('got-header:set-cookie', [{ got: 'set-cookie: a=1\nset-cookie: b=2\n' }]);
  assert.match(value, /a=1.*b=2/);
});

test('an empty value, a list and an object are shown with what they hold', async () => {
  const urls = ['?id=', '?x=1'].map((query) => `${HOME}e${query}`);
  const site = new Site(HOME);
  const at = site.script(`${HOME}a.js`, 'function a(){}');
  for (const url of urls) site.request(at(1), url, { method: 'POST', body: '{"l":[5,6],"o":{"a":1,"b":{"c":2}}}' });
  const session = new Session();
  session.feed(site.end());
  session.end();
  const values = async (name) => (await new RequestFields(session).values(session.items, readField(name))).map(([, v]) => v); // prettier-ignore
  assert.deepEqual(await values('query:id'), ['']);
  assert.deepEqual(await values('sent:$.l'), ['[5, 6]', '[5, 6]']);
  assert.deepEqual(await values('sent:$.o'), ['{a: 1, b.c: 2}', '{a: 1, b.c: 2}']);
});

test('a long value typed whole finds its request and not the one that begins alike', () => {
  const [a, b] = ['x', 'y'].map((end) => 'k'.repeat(600) + end);
  const item = { kind: 'send', inside: { 'sent:$.t': shownValue(a) } };
  assert.deepEqual([a, b].map((text) => filterOf(`sent:$.t=${text}`)(item)), [true, false]); // prettier-ignore
});
